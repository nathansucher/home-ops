import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Cpu,
  Flame,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  Breaker,
  ElectricalWarning,
  PanelDetail,
  getCircuitLoadStatus,
} from '../../types/panel';
import { formatAmps } from '../../types/floor';
import { safeHexColor } from '../../utils/color';
import {
  formatSlotSummary,
  getPanelRows,
  getSlotPhaseLeg,
  PanelRowSlots,
} from '../../utils/panelGeometry';

interface PanelBoardProps {
  panel: PanelDetail;
  warnings: ElectricalWarning[];
  selectedBreakerId?: string | null;
  highlightedBreakerIds?: Set<string>;
  generatorOnlyFilter?: boolean;
  readOnly?: boolean;
  onSelectBreaker: (breaker: Breaker) => void;
  onToggleBreaker?: (breaker: Breaker) => void;
  onHoverBreaker?: (breaker: Breaker | null) => void;
  onClickEmptySlot?: (slotNumber: number, halfSlot: 'A' | 'B', busSection: 'main' | 'upper' | 'lower') => void;
  onJumpToPanel?: (panelId: string) => void;
}

export function PanelBoard({
  panel,
  warnings,
  selectedBreakerId,
  highlightedBreakerIds,
  generatorOnlyFilter = false,
  readOnly = false,
  onSelectBreaker,
  onToggleBreaker,
  onHoverBreaker,
  onClickEmptySlot,
  onJumpToPanel,
}: PanelBoardProps) {
  const [hoveredLowerMain, setHoveredLowerMain] = useState(false);

  const rows = useMemo(() => getPanelRows(panel), [panel]);
  const isSingleCol = panel.column_layout === 'single';
  const isPushmatic = panel.breaker_style === 'pushmatic';

  const warningBreakerIds = useMemo(() => {
    const map = new Map<string, ElectricalWarning[]>();
    for (const w of warnings) {
      if (!w.breaker_id) continue;
      if (!map.has(w.breaker_id)) map.set(w.breaker_id, []);
      map.get(w.breaker_id)!.push(w);
    }
    return map;
  }, [warnings]);

  const sections = useMemo(() => {
    if (panel.bus_type !== 'split_bus' || !panel.split_upper_slots) {
      return [{ key: 'main' as const, title: null, rows }];
    }
    const upperMax = panel.split_upper_slots;
    const upperRows = rows.filter(
      (r) =>
        (r.leftSlot !== null && r.leftSlot <= upperMax) ||
        (r.rightSlot !== null && r.rightSlot <= upperMax)
    );
    const lowerRows = rows.filter(
      (r) =>
        (r.leftSlot !== null && r.leftSlot > upperMax) ||
        (r.rightSlot !== null && r.rightSlot > upperMax)
    );
    return [
      {
        key: 'upper' as const,
        title: 'UPPER BUS — Service Disconnects (Rule of Six)',
        rows: upperRows,
      },
      {
        key: 'lower' as const,
        title: 'LOWER BUS — Branch Circuits (Fed by Lower-Bus Main)',
        rows: lowerRows,
      },
    ];
  }, [panel.bus_type, panel.split_upper_slots, rows]);

  const roleBadge =
    panel.panel_role === 'main_service'
      ? 'Main Service (Bonded)'
      : panel.panel_role === 'meter_main'
        ? 'Meter-Main'
        : 'Subpanel (Isolated N/G)';

  const busLabel =
    panel.bus_type === 'split_bus'
      ? 'Split-Bus'
      : panel.bus_type === 'main_breaker'
        ? 'Main Breaker'
        : 'Main Lug Only';

  return (
    <div className="min-w-0 rounded-2xl border-2 border-slate-300 bg-slate-200/80 p-3 sm:p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
      {/* Steel enclosure header plate */}
      <div className="mb-4 rounded-xl border border-slate-300 bg-white p-3.5 dark:border-slate-700/80 dark:bg-slate-950/90">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-bold tracking-tight">
                {panel.name}
              </h2>
              <span className="rounded-md border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {roleBadge}
              </span>
              <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                {isPushmatic ? 'Bulldog Pushmatic' : 'Toggle'} · {busLabel}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {[
                panel.location && `Location: ${panel.location}`,
                panel.main_amperage ? `${panel.main_amperage}A` : null,
                panel.voltage,
                `${panel.total_slots} Spaces`,
                panel.plug_on_neutral ? 'Plug-On Neutral' : null,
                panel.manufacturer || null,
                panel.model_number ? `(${panel.model_number})` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          {panel.fed_by && onJumpToPanel && (
            <button
              type="button"
              onClick={() => onJumpToPanel(panel.fed_by!.panel_id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
            >
              <Cpu className="h-3.5 w-3.5" />
              Fed from {panel.fed_by.panel_name}
              {panel.fed_by.breaker_label ? ` (${panel.fed_by.breaker_label})` : ''}
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Main Disconnect / MLO header block */}
        {panel.bus_type === 'main_breaker' && (
          <div className="mt-3 flex items-center justify-center">
            <div className="flex items-center gap-3 rounded-lg border-2 border-slate-400 bg-slate-100 px-5 py-2 dark:border-slate-600 dark:bg-slate-800/90">
              <div className="h-4 w-8 rounded-xs bg-slate-900 dark:bg-slate-950 border border-slate-500 flex items-center justify-end px-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-400" />
              </div>
              <div className="text-center">
                <div className="text-[11px] font-bold uppercase tracking-wider">
                  Main Breaker
                </div>
                <div className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                  {panel.main_amperage ? `${panel.main_amperage}A` : 'Main'} · {panel.voltage}
                </div>
              </div>
            </div>
          </div>
        )}

        {panel.bus_type === 'main_lug' && (
          <div className="mt-3 flex items-center justify-center">
            <div className="rounded-lg border border-dashed border-slate-400 px-4 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-600 dark:text-slate-300">
              Main Lug Only (MLO) — No Main Disconnect in Enclosure
            </div>
          </div>
        )}
      </div>

      {/* Bus sections */}
      <div className="space-y-4">
        {sections.map((section) => {
          const isLowerHighlighted = section.key === 'lower' && hoveredLowerMain;
          return (
            <div
              key={section.key}
              className={`rounded-xl border p-2.5 sm:p-3 transition ${
                isLowerHighlighted
                  ? 'border-amber-400 bg-amber-500/10 ring-2 ring-amber-400/50'
                  : 'border-slate-300 bg-slate-100/90 dark:border-slate-700/80 dark:bg-slate-950/75'
              }`}
            >
              {section.title && (
                <div className="mb-2.5 flex items-center justify-between border-b border-slate-300 pb-1.5 dark:border-slate-800">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    {section.title}
                  </span>
                  {section.key === 'lower' && hoveredLowerMain && (
                    <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                      De-energized by Lower-Bus Main
                    </span>
                  )}
                </div>
              )}

              <SectionGrid
                panel={panel}
                sectionKey={section.key}
                rows={section.rows}
                isSingleCol={isSingleCol}
                isPushmatic={isPushmatic}
                selectedBreakerId={selectedBreakerId}
                highlightedBreakerIds={highlightedBreakerIds}
                generatorOnlyFilter={generatorOnlyFilter}
                readOnly={readOnly}
                warningBreakerIds={warningBreakerIds}
                onSelectBreaker={onSelectBreaker}
                onToggleBreaker={onToggleBreaker}
                onHoverBreaker={onHoverBreaker}
                onClickEmptySlot={readOnly ? undefined : onClickEmptySlot}
                onHoverLowerMain={setHoveredLowerMain}
                onJumpToPanel={onJumpToPanel}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface SectionGridProps {
  panel: PanelDetail;
  sectionKey: 'main' | 'upper' | 'lower';
  rows: PanelRowSlots[];
  isSingleCol: boolean;
  isPushmatic: boolean;
  selectedBreakerId?: string | null;
  highlightedBreakerIds?: Set<string>;
  generatorOnlyFilter: boolean;
  readOnly: boolean;
  warningBreakerIds: Map<string, ElectricalWarning[]>;
  onSelectBreaker: (breaker: Breaker) => void;
  onToggleBreaker?: (breaker: Breaker) => void;
  onHoverBreaker?: (breaker: Breaker | null) => void;
  onClickEmptySlot?: (slotNumber: number, halfSlot: 'A' | 'B', busSection: 'main' | 'upper' | 'lower') => void;
  onHoverLowerMain: (hovering: boolean) => void;
  onJumpToPanel?: (panelId: string) => void;
}

function SectionGrid({
  panel,
  sectionKey,
  rows,
  isSingleCol,
  isPushmatic,
  selectedBreakerId,
  highlightedBreakerIds,
  generatorOnlyFilter,
  readOnly,
  warningBreakerIds,
  onSelectBreaker,
  onToggleBreaker,
  onHoverBreaker,
  onClickEmptySlot,
  onHoverLowerMain,
  onJumpToPanel,
}: SectionGridProps) {
  // Build slot -> rowIndex & columnSide lookup
  const slotPos = new Map<number, { rowIdx: number; side: 'left' | 'right' }>();
  rows.forEach((r, idx) => {
    if (r.leftSlot !== null) slotPos.set(r.leftSlot, { rowIdx: idx, side: 'left' });
    if (r.rightSlot !== null) slotPos.set(r.rightSlot, { rowIdx: idx, side: 'right' });
  });

  // Track claimed half-slots so empty half/full slots render cleanly
  const claimedHalfSlots = new Map<string, Breaker>();
  const sectionBreakers: Breaker[] = [];
  for (const b of panel.breakers) {
    const belongs = b.slots.some((s) => slotPos.has(s.slot_number));
    if (belongs) {
      sectionBreakers.push(b);
      for (const s of b.slots) {
        claimedHalfSlots.set(`${s.slot_number}:${s.half_slot}`, b);
      }
    }
  }

  const totalSubRows = rows.length * 2;
  const gridColsClass = isSingleCol
    ? 'grid-cols-[44px_minmax(0,1fr)]'
    : 'grid-cols-[40px_minmax(0,1fr)_16px_minmax(0,1fr)_40px]';

  return (
    <div className={isSingleCol ? undefined : 'overflow-x-auto'}>
      <div
        className={`grid ${gridColsClass} gap-x-1 gap-y-1 ${isSingleCol ? '' : 'min-w-[520px]'}`}
        style={{
          gridTemplateRows: `repeat(${totalSubRows}, minmax(26px, auto))`,
        }}
      >
      {/* Center copper/aluminum bus spine for 2-col panels */}
      {!isSingleCol && totalSubRows > 0 && (
        <div
          className="col-start-3 flex flex-col items-center justify-center rounded-sm bg-slate-300/80 dark:bg-slate-800/90 border border-slate-400/50 dark:border-slate-700"
          style={{ gridRow: `1 / span ${totalSubRows}` }}
          aria-hidden="true"
        >
          <div className="h-full w-1 rounded-full bg-gradient-to-b from-amber-500/40 via-slate-400/40 to-amber-500/40" />
        </div>
      )}

      {/* Slot numbers + empty slot buttons */}
      {rows.map((row, rIdx) => {
        const subStart = rIdx * 2 + 1;
        return (
          <RowBackdrop
            key={row.rowIndex}
            panel={panel}
            row={row}
            subStart={subStart}
            isSingleCol={isSingleCol}
            sectionKey={sectionKey}
            claimedHalfSlots={claimedHalfSlots}
            onClickEmptySlot={onClickEmptySlot}
          />
        );
      })}

      {/* Placed breakers */}
      {sectionBreakers.map((breaker) => {
        const placement = computeBreakerGridPlacement(breaker, slotPos, isSingleCol);
        if (!placement) return null;

        const dimmed = generatorOnlyFilter && !breaker.is_generator_backed;
        const isSelected =
          selectedBreakerId === breaker.id ||
          (highlightedBreakerIds?.has(breaker.id) ?? false);
        const breakerWarnings = warningBreakerIds.get(breaker.id) ?? [];

        return (
          <BreakerCard
            key={breaker.id}
            breaker={breaker}
            isPushmatic={isPushmatic}
            isSelected={isSelected}
            dimmed={dimmed}
            readOnly={readOnly}
            warnings={breakerWarnings}
            gridColumn={placement.gridColumn}
            gridRow={placement.gridRow}
            onSelect={() => onSelectBreaker(breaker)}
            onToggle={onToggleBreaker ? () => onToggleBreaker(breaker) : undefined}
            onHover={(hovering) => onHoverBreaker?.(hovering ? breaker : null)}
            onHoverLowerMain={
              breaker.device_role === 'lower_bus_main' ? onHoverLowerMain : undefined
            }
            onJumpToPanel={onJumpToPanel}
          />
        );
      })}
      </div>
    </div>
  );
}

function RowBackdrop({
  panel,
  row,
  subStart,
  isSingleCol,
  sectionKey,
  claimedHalfSlots,
  onClickEmptySlot,
}: {
  panel: PanelDetail;
  row: PanelRowSlots;
  subStart: number;
  isSingleCol: boolean;
  sectionKey: 'main' | 'upper' | 'lower';
  claimedHalfSlots: Map<string, Breaker>;
  onClickEmptySlot?: (slotNumber: number, halfSlot: 'A' | 'B', busSection: 'main' | 'upper' | 'lower') => void;
}) {
  const renderSlotNumberCell = (slotNum: number | null, colStart: number) => {
    if (slotNum === null) return null;
    const leg = getSlotPhaseLeg(
      slotNum,
      panel.column_layout,
      panel.phase_layout,
      panel.total_slots
    );
    return (
      <div
        className="flex flex-col items-center justify-center rounded-md bg-slate-200/80 text-[11px] font-mono font-semibold text-slate-600 dark:bg-slate-900 dark:text-slate-400"
        style={{ gridColumn: `${colStart} / span 1`, gridRow: `${subStart} / span 2` }}
      >
        <span>{slotNum}</span>
        <span
          className={`text-[9px] font-bold ${
            leg === 'L1' ? 'text-sky-700 dark:text-sky-400' : 'text-rose-700 dark:text-rose-400'
          }`}
        >
          {leg}
        </span>
      </div>
    );
  };

  const renderEmptySlots = (slotNum: number | null, colStart: number) => {
    if (slotNum === null) return null;
    const claimA = claimedHalfSlots.get(`${slotNum}:A`);
    const claimB = claimedHalfSlots.get(`${slotNum}:B`);

    if (!claimA && !claimB) {
      if (!onClickEmptySlot) {
        return (
          <div
            style={{ gridColumn: `${colStart} / span 1`, gridRow: `${subStart} / span 2` }}
            className="flex min-w-0 items-center justify-center rounded-lg border border-dashed border-slate-300/80 bg-white/30 px-2 text-xs text-slate-500 dark:border-slate-700/60 dark:bg-slate-900/30 dark:text-slate-500 min-h-[52px]"
          >
            <span className="text-[11px]">Empty #{slotNum}</span>
          </div>
        );
      }
      return (
        <button
          type="button"
          onClick={() => onClickEmptySlot(slotNum, 'A', sectionKey)}
          style={{ gridColumn: `${colStart} / span 1`, gridRow: `${subStart} / span 2` }}
          className="group flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 bg-white/50 px-2 text-xs text-slate-500 transition hover:border-amber-500/70 hover:bg-amber-500/10 hover:text-amber-700 dark:border-slate-700/80 dark:bg-slate-900/50 dark:text-slate-500 dark:hover:text-amber-400 min-h-[52px]"
          title={`Add breaker at slot ${slotNum}`}
        >
          <Plus className="h-3.5 w-3.5 opacity-60 group-hover:opacity-100" />
          <span className="text-[11px]">Empty #{slotNum}</span>
        </button>
      );
    }

    return (
      <>
        {!claimA &&
          (onClickEmptySlot ? (
            <button
              type="button"
              onClick={() => onClickEmptySlot(slotNum, 'A', sectionKey)}
              style={{ gridColumn: `${colStart} / span 1`, gridRow: `${subStart} / span 1` }}
              className="flex cursor-pointer items-center justify-center gap-1 rounded-md border border-dashed border-slate-300 bg-white/40 text-[10px] text-slate-500 hover:border-amber-500 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-500 dark:hover:text-amber-400"
            >
              <Plus className="h-3 w-3" /> {slotNum}A
            </button>
          ) : (
            <div
              style={{ gridColumn: `${colStart} / span 1`, gridRow: `${subStart} / span 1` }}
              className="flex items-center justify-center rounded-md border border-dashed border-slate-300/80 bg-white/30 text-[10px] text-slate-500 dark:border-slate-700/60 dark:bg-slate-900/30 dark:text-slate-500"
            >
              {slotNum}A
            </div>
          ))}
        {!claimB &&
          (onClickEmptySlot ? (
            <button
              type="button"
              onClick={() => onClickEmptySlot(slotNum, 'B', sectionKey)}
              style={{ gridColumn: `${colStart} / span 1`, gridRow: `${subStart + 1} / span 1` }}
              className="flex cursor-pointer items-center justify-center gap-1 rounded-md border border-dashed border-slate-300 bg-white/40 text-[10px] text-slate-500 hover:border-amber-500 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-500 dark:hover:text-amber-400"
            >
              <Plus className="h-3 w-3" /> {slotNum}B
            </button>
          ) : (
            <div
              style={{ gridColumn: `${colStart} / span 1`, gridRow: `${subStart + 1} / span 1` }}
              className="flex items-center justify-center rounded-md border border-dashed border-slate-300/80 bg-white/30 text-[10px] text-slate-500 dark:border-slate-700/60 dark:bg-slate-900/30 dark:text-slate-500"
            >
              {slotNum}B
            </div>
          ))}
      </>
    );
  };

  return (
    <>
      {renderSlotNumberCell(row.leftSlot, 1)}
      {renderEmptySlots(row.leftSlot, 2)}
      {!isSingleCol && renderEmptySlots(row.rightSlot, 4)}
      {!isSingleCol && renderSlotNumberCell(row.rightSlot, 5)}
    </>
  );
}

function computeBreakerGridPlacement(
  breaker: Breaker,
  slotPos: Map<number, { rowIdx: number; side: 'left' | 'right' }>,
  isSingleCol: boolean
): { gridColumn: string; gridRow: string } | null {
  let minSub = Infinity;
  let maxSub = -Infinity;
  let hasLeft = false;
  let hasRight = false;

  for (const s of breaker.slots) {
    const pos = slotPos.get(s.slot_number);
    if (!pos) continue;
    const sub = pos.rowIdx * 2 + (s.half_slot === 'A' ? 1 : 2);
    if (sub < minSub) minSub = sub;
    if (sub > maxSub) maxSub = sub;
    if (pos.side === 'left') hasLeft = true;
    if (pos.side === 'right') hasRight = true;
  }

  if (!Number.isFinite(minSub)) return null;
  const spanRows = maxSub - minSub + 1;
  const gridRow = `${minSub} / span ${spanRows}`;

  if (isSingleCol) {
    return { gridColumn: '2 / span 1', gridRow };
  }
  if (hasLeft && hasRight) {
    return { gridColumn: '2 / 5', gridRow };
  }
  if (hasRight) {
    return { gridColumn: '4 / span 1', gridRow };
  }
  return { gridColumn: '2 / span 1', gridRow };
}

function BreakerCard({
  breaker,
  isPushmatic,
  isSelected,
  dimmed,
  readOnly,
  warnings,
  gridColumn,
  gridRow,
  onSelect,
  onToggle,
  onHover,
  onHoverLowerMain,
  onJumpToPanel,
}: {
  breaker: Breaker;
  isPushmatic: boolean;
  isSelected: boolean;
  dimmed: boolean;
  readOnly: boolean;
  warnings: ElectricalWarning[];
  gridColumn: string;
  gridRow: string;
  onSelect: () => void;
  onToggle?: () => void;
  onHover?: (hovering: boolean) => void;
  onHoverLowerMain?: (hovering: boolean) => void;
  onJumpToPanel?: (panelId: string) => void;
}) {
  const isBlank = breaker.device_role === 'blank';
  const isSpare = breaker.device_role === 'spare';
  const isLowerMain = breaker.device_role === 'lower_bus_main';
  const isSpd = breaker.device_role === 'surge_protector';
  const slotText = formatSlotSummary(breaker.slots);
  const loadStatus = !isBlank
    ? getCircuitLoadStatus(
        breaker.estimated_load_amps,
        breaker.amperage,
        breaker.nec_design_amps
      )
    : { pct: null, level: 'none' as const };
  const hasOverloadWarning = warnings.some((w) => w.code === 'circuit_overload');

  const displayName =
    breaker.label || (isSpare ? 'Spare' : isBlank ? 'Filler Plate' : 'Unlabeled Circuit');

  return (
    <div
      data-breaker-id={breaker.id}
      onMouseEnter={() => {
        onHover?.(true);
        onHoverLowerMain?.(true);
      }}
      onMouseLeave={() => {
        onHover?.(false);
        onHoverLowerMain?.(false);
      }}
      style={{ gridColumn, gridRow }}
      className={`relative flex min-w-0 items-center justify-between gap-2 overflow-hidden rounded-lg border px-2.5 py-1.5 text-left transition select-none ${
        isBlank
          ? 'border-slate-300 bg-slate-200/80 text-slate-600 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400'
          : isSpare
            ? 'border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300'
            : isLowerMain
              ? 'border-amber-500/70 bg-amber-500/15 hover:bg-amber-500/25 dark:bg-amber-500/15'
              : 'border-slate-300 bg-white hover:border-amber-500/70 dark:border-slate-700 dark:bg-slate-800/95 dark:hover:border-amber-400/70'
      } ${isSelected ? 'ring-2 ring-amber-400 border-amber-400' : ''} ${
        dimmed ? 'opacity-30' : ''
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-label={`${displayName}, slot ${slotText}${breaker.amperage ? `, ${breaker.amperage}A` : ''}`}
        className="absolute inset-0 rounded-lg cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400"
      />

      {/* Left color bar */}
      <div
        className="pointer-events-none absolute inset-y-1 left-1 w-1 rounded-full"
        style={{ backgroundColor: safeHexColor(breaker.color, '#64748b') }}
      />

      <div className="pointer-events-none relative ml-2 flex min-w-0 flex-1 items-center gap-2">
        {/* Authentic physical actuator face: Pushmatic button vs Toggle handle */}
        {!isBlank &&
          (isPushmatic ? (
            <div
              className="flex shrink-0 flex-col items-center justify-center rounded-sm border border-slate-500 bg-slate-900 px-1.5 py-1 shadow-inner"
              title="Bulldog Pushmatic Push-Button"
            >
              <div className="h-2.5 w-5 rounded-[2px] border border-slate-600 bg-slate-700 shadow-xs" />
              <span
                className={`mt-0.5 text-[8px] font-bold leading-none ${
                  breaker.is_on ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {breaker.is_on ? 'ON' : 'OFF'}
              </span>
            </div>
          ) : (
            <div
              className="flex h-7 w-5 shrink-0 flex-col items-center justify-between rounded-sm border border-slate-400 bg-slate-200 p-0.5 dark:border-slate-600 dark:bg-slate-900"
              title={breaker.is_on ? 'ON' : 'OFF'}
            >
              <span
                className={`h-2.5 w-3.5 rounded-[2px] ${
                  breaker.is_on ? 'bg-slate-800 dark:bg-slate-200' : 'bg-transparent'
                }`}
              />
              <span
                className={`h-2.5 w-3.5 rounded-[2px] ${
                  !breaker.is_on ? 'bg-red-500' : 'bg-transparent'
                }`}
              />
            </div>
          ))}

        {/* Amp rating */}
        <div className="shrink-0 text-center">
          <div className="text-xs font-bold tabular-nums">
            {isBlank ? 'BLANK' : breaker.amperage ? `${breaker.amperage}A` : '—'}
          </div>
          <div className="text-[9px] text-slate-600 dark:text-slate-400">
            {breaker.poles}P · #{slotText}
          </div>
        </div>

        {/* Circuit Label & Badges */}
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold">
            {breaker.label || (isSpare ? 'Spare' : isBlank ? 'Filler Plate' : 'Unlabeled Circuit')}
          </div>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1">
            {breaker.protection_type !== 'standard' && (
              <span className="rounded-sm bg-sky-500/15 px-1 py-0.2 text-[9px] font-bold uppercase text-sky-700 dark:text-sky-300">
                {breaker.protection_type}
              </span>
            )}
            {isLowerMain && (
              <span className="rounded-sm bg-amber-500/20 px-1 text-[9px] font-bold uppercase text-amber-800 dark:text-amber-300">
                Lower Bus Main
              </span>
            )}
            {isSpd && (
              <span className="inline-flex items-center gap-0.5 rounded-sm bg-emerald-500/15 px-1 text-[9px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="h-2.5 w-2.5" /> SPD
              </span>
            )}
            {breaker.device_role === 'generator_interlock' && (
              <span className="inline-flex items-center gap-0.5 rounded-sm bg-orange-500/15 px-1 text-[9px] font-bold uppercase text-orange-700 dark:text-orange-300">
                <ShieldAlert className="h-2.5 w-2.5" /> Interlock
              </span>
            )}
            {breaker.is_generator_backed && (
              <span
                className="inline-flex items-center gap-0.5 rounded-sm bg-emerald-500/15 px-1 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300"
                title="Generator backed"
              >
                <Flame className="h-2.5 w-2.5" /> Gen
              </span>
            )}
            {breaker.handle_tie_group && (
              <span className="max-w-full truncate rounded-sm bg-purple-500/15 px-1 text-[9px] font-semibold text-purple-700 dark:text-purple-300">
                MWBC: {breaker.handle_tie_group}
              </span>
            )}
            {breaker.wire_gauge && (
              <span className="text-[9px] text-slate-600 dark:text-slate-400">
                {breaker.wire_gauge}
              </span>
            )}
            {loadStatus.level !== 'none' && (
              <span
                className={`rounded-sm px-1 text-[9px] font-semibold tabular-nums ${
                  loadStatus.level === 'overload'
                    ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                    : loadStatus.level === 'high'
                      ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
                title={`Operating: ${formatAmps(breaker.estimated_load_amps)}A · Continuous: ${formatAmps(breaker.continuous_load_amps)}A · All-on peak: ${formatAmps(breaker.connected_peak_amps)}A`}
              >
                {formatAmps(breaker.estimated_load_amps)}A
                {breaker.amperage ? ` / ${breaker.amperage}A` : ''}
                {loadStatus.pct !== null ? ` · ${loadStatus.pct}%` : ''}
              </span>
            )}
            {breaker.target_panel_id && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToPanel?.(breaker.target_panel_id!);
                }}
                className="pointer-events-auto relative z-10 inline-flex max-w-full items-center gap-0.5 rounded-sm bg-indigo-500/15 px-1 text-[9px] font-semibold text-indigo-700 hover:bg-indigo-500/25 dark:text-indigo-300"
              >
                <Zap className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">{breaker.target_panel_name || 'Subpanel'}</span>
                <ArrowUpRight className="h-2.5 w-2.5 shrink-0" />
              </button>
            )}
          </div>
          {loadStatus.level !== 'none' && loadStatus.pct !== null && (
            <div className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700/80">
              <div
                className={`h-full rounded-full ${
                  loadStatus.level === 'overload'
                    ? 'bg-red-600 dark:bg-red-500'
                    : loadStatus.level === 'high'
                      ? 'bg-amber-600 dark:bg-amber-500'
                      : 'bg-emerald-600 dark:bg-emerald-500'
                }`}
                style={{ width: `${Math.min(100, loadStatus.pct)}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {/* Right indicators: quick ON/OFF + warning + linked fixture count */}
      <div className="relative z-10 flex shrink-0 items-center gap-1.5">
        {onToggle && !readOnly && !isBlank && (
          <button
            type="button"
            aria-pressed={breaker.is_on}
            aria-label={`Turn ${breaker.label || `Slot #${slotText}`} ${breaker.is_on ? 'OFF' : 'ON'}`}
            title={breaker.is_on ? 'Quick switch OFF' : 'Quick switch ON'}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            className={`rounded-md border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide transition ${
              breaker.is_on
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                : 'border-red-500/40 bg-red-500/15 text-red-700 hover:bg-red-500/25 dark:text-red-300'
            }`}
          >
            {breaker.is_on ? 'ON' : 'OFF'}
          </button>
        )}
        {warnings.length > 0 && (
          <span
            className={
              hasOverloadWarning
                ? 'text-red-600 dark:text-red-400'
                : 'text-amber-600 dark:text-amber-500'
            }
            title={warnings.map((w) => w.message).join('\n')}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
          </span>
        )}
        {breaker.linked_fixture_count > 0 && (
          <span
            className="rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
            title={`${breaker.linked_fixture_count} linked floor-plan fixtures`}
          >
            {breaker.linked_fixture_count}
          </span>
        )}
      </div>
    </div>
  );
}
