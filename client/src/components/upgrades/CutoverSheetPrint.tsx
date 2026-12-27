import { useId } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import {
  ACCESSORY_TYPE_LABELS,
  Breaker,
  BreakerStyle,
  BusType,
  PanelAccessory,
} from '../../types/panel';
import { NecChecklist, UpgradeDetail } from '../../types/upgrade';
import { formatSlotSummary } from '../../utils/panelGeometry';
import { useDialogBehavior } from '../ui/Modal';

const BREAKER_STYLE_LABELS: Record<BreakerStyle, string> = {
  toggle: 'Toggle',
  pushmatic: 'Pushmatic',
};

const BUS_TYPE_LABELS: Record<BusType, string> = {
  main_breaker: 'Main Breaker',
  main_lug: 'Main Lug',
  split_bus: 'Split-Bus',
};

interface CutoverSheetPrintProps {
  upgrade: UpgradeDetail;
  onClose: () => void;
}

export function CutoverSheetPrint({ upgrade, onClose }: CutoverSheetPrintProps) {
  const titleId = useId();
  const { dialogRef, handleBackdropPointerDown, handleBackdropClick } =
    useDialogBehavior({ onClose });
  const sourceMap = new Map(upgrade.source_panel.breakers.map((b) => [b.id, b]));
  const targetMap = new Map(upgrade.target_panel.breakers.map((b) => [b.id, b]));

  const mappedTargetIds = new Set(
    upgrade.mappings
      .map((m) => m.target_breaker_id)
      .filter((id): id is string => Boolean(id))
  );
  const newOnlyTargets = upgrade.target_panel.breakers.filter(
    (b) => !mappedTargetIds.has(b.id) && b.device_role !== 'blank'
  );

  const sourceAccessoryMap = new Map(
    upgrade.source_panel.accessories.map((a) => [a.id, a])
  );
  const carriedSourceIds = new Set(
    upgrade.bom.carried_over_accessories
      .map((a) => a.source_accessory_id)
      .filter((id): id is string => Boolean(id))
  );

  const accessoriesList: {
    kind: 'carry_over' | 'new' | 'not_transferred';
    item: PanelAccessory;
  }[] = [
    ...upgrade.bom.carried_over_accessories.map((item) => ({
      kind: 'carry_over' as const,
      item,
    })),
    ...upgrade.bom.new_accessories.map((item) => ({
      kind: 'new' as const,
      item,
    })),
    ...upgrade.source_panel.accessories
      .filter((a) => !carriedSourceIds.has(a.id))
      .map((item) => ({
        kind: 'not_transferred' as const,
        item,
      })),
  ];

  let checklist: Partial<NecChecklist> = {};
  try {
    checklist = JSON.parse(upgrade.checklist_json || '{}');
  } catch {
    checklist = {};
  }

  const circuitFlags = (b: Breaker, includeProtectionAndGen = true): string => {
    const flags: string[] = [];
    if (b.wire_gauge) flags.push(b.wire_gauge);
    if (includeProtectionAndGen && b.protection_type !== 'standard') {
      flags.push(b.protection_type.toUpperCase());
    }
    if (includeProtectionAndGen && b.is_generator_backed) {
      flags.push('GEN-BACKED');
    }
    if (b.conductor_material === 'aluminum') flags.push('ALUMINUM');
    if (b.is_grounded === 'no') flags.push('UNGROUNDED');
    if (b.handle_tie_group) flags.push(`MWBC:${b.handle_tie_group}`);
    return flags.join(' · ');
  };

  return createPortal(
    <div
      className="print-only-container fixed inset-0 z-50 overflow-y-auto bg-black/80 p-4 sm:p-8 backdrop-blur-xs"
      onPointerDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="mx-auto max-w-5xl space-y-4 outline-none"
      >
        <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-slate-100">
          <div className="text-sm font-medium">
            Electrician Cutover Sheet — {upgrade.name}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Cutover Sheet
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="print-sheet rounded-xl border border-slate-300 bg-white p-4 sm:p-6 text-black shadow-2xl space-y-4">
          <div className="border-b-2 border-black pb-3 flex flex-wrap justify-between gap-4">
            <div>
              <h1 id={titleId} className="text-xl font-bold uppercase tracking-tight">
                Panel Swap Cutover Sheet — {upgrade.name}
              </h1>
              <p className="text-xs text-slate-700 mt-0.5">
                <strong>From:</strong> {upgrade.source_panel.name} (
                {upgrade.source_panel.main_amperage ? `${upgrade.source_panel.main_amperage}A, ` : ''}
                {upgrade.source_panel.total_slots} spaces,{' '}
                {BREAKER_STYLE_LABELS[upgrade.source_panel.breaker_style] ??
                  upgrade.source_panel.breaker_style}
                ,{' '}
                {BUS_TYPE_LABELS[upgrade.source_panel.bus_type] ?? upgrade.source_panel.bus_type}
                ) → <strong>To:</strong> {upgrade.target_panel.name} (
                {upgrade.target_panel.main_amperage ?? '—'}A, {upgrade.target_panel.total_slots} spaces,{' '}
                {upgrade.target_panel.plug_on_neutral ? 'Plug-On Neutral' : 'Standard Neutral'})
              </p>
            </div>
            <div className="text-right text-[11px] text-slate-600">
              {upgrade.target_date ? `Target Date: ${upgrade.target_date}` : `Printed ${new Date().toLocaleDateString()}`}
            </div>
          </div>

          {upgrade.warnings.length > 0 && (
            <div className="border border-black bg-amber-50 p-2.5 text-xs space-y-1 print:[-webkit-print-color-adjust:exact] print:[print-color-adjust:exact]">
              <div className="font-bold uppercase text-[11px]">
                Pre-Swap Electrical Warnings ({upgrade.warnings.length})
              </div>
              {upgrade.warnings.map((w, i) => (
                <div key={i}>• {w.message}</div>
              ))}
            </div>
          )}

          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full border-collapse border border-black text-left text-xs">
              <thead>
                <tr className="break-inside-avoid bg-slate-200 text-[11px] uppercase print:[-webkit-print-color-adjust:exact] print:[print-color-adjust:exact]">
                  <th className="border border-black px-2 py-1">Old Slot &amp; Circuit</th>
                <th className="border border-black px-2 py-1">Wire &amp; Flags</th>
                <th className="w-20 border border-black px-2 py-1 text-center">Action</th>
                <th className="border border-black px-2 py-1">New Slot, Amps &amp; Protection</th>
                <th className="border border-black px-2 py-1">Cutover Notes</th>
              </tr>
            </thead>
            <tbody>
              {upgrade.source_panel.breakers
                .filter((b) => b.device_role !== 'blank')
                .map((src) => {
                  const rows = upgrade.mappings.filter(
                    (m) => m.source_breaker_id === src.id
                  );
                  if (rows.length === 0) {
                    return (
                      <tr
                        key={src.id}
                        className="break-inside-avoid bg-red-50 print:[-webkit-print-color-adjust:exact] print:[print-color-adjust:exact]"
                      >
                        <td className="border border-black px-2 py-1.5">
                          <strong>#{formatSlotSummary(src.slots)}</strong> · {src.label || 'Unnamed'} ({src.amperage ?? '—'}A {src.poles}P)
                        </td>
                        <td className="border border-black px-2 py-1.5 text-[11px]">
                          {circuitFlags(src) || '—'}
                        </td>
                        <td className="border border-black px-2 py-1.5 text-center font-bold text-red-700">
                          UNMAPPED
                        </td>
                        <td className="border border-black px-2 py-1.5">—</td>
                        <td className="border border-black px-2 py-1.5">—</td>
                      </tr>
                    );
                  }
                  return rows.map((m) => {
                    const tgt = m.target_breaker_id
                      ? targetMap.get(m.target_breaker_id)
                      : undefined;
                    return (
                      <tr key={m.id} className="break-inside-avoid align-top">
                        <td className="border border-black px-2 py-1.5">
                          <strong>#{formatSlotSummary(src.slots)}</strong> ·{' '}
                          {src.label || 'Unnamed'} ({src.amperage ?? '—'}A {src.poles}P)
                        </td>
                        <td className="border border-black px-2 py-1.5 text-[11px]">
                          {circuitFlags(src) || '—'}
                        </td>
                        <td className="border border-black px-2 py-1.5 text-center font-bold uppercase text-[10px]">
                          {m.action}
                        </td>
                        <td className="border border-black px-2 py-1.5">
                          {m.action === 'retire' ? (
                            <span className="italic text-slate-600">Retired / Decommissioned</span>
                          ) : tgt ? (
                            <span>
                              <strong>#{formatSlotSummary(tgt.slots)}</strong> · {tgt.label || 'Unnamed'} (
                              {tgt.amperage ?? '—'}A {tgt.poles}P
                              {tgt.protection_type !== 'standard'
                                ? ` ${tgt.protection_type.toUpperCase()}`
                                : ''}
                              {tgt.is_generator_backed ? ' · GEN-BACKED' : ''})
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="border border-black px-2 py-1.5 text-[11px]">
                          {m.cutover_notes || '—'}
                        </td>
                      </tr>
                    );
                  });
                })}

              {newOnlyTargets.map((nt) => (
                <tr
                  key={nt.id}
                  className="break-inside-avoid bg-emerald-50 print:[-webkit-print-color-adjust:exact] print:[print-color-adjust:exact]"
                >
                  <td className="border border-black px-2 py-1.5 italic text-slate-600">
                    (New Circuit)
                  </td>
                  <td className="border border-black px-2 py-1.5 text-[11px]">
                    {circuitFlags(nt, false) || '—'}
                  </td>
                  <td className="border border-black px-2 py-1.5 text-center font-bold uppercase text-[10px]">
                    NEW
                  </td>
                  <td className="border border-black px-2 py-1.5">
                    <strong>#{formatSlotSummary(nt.slots)}</strong> · {nt.label || 'Unnamed'} (
                    {nt.amperage ?? '—'}A {nt.poles}P
                    {nt.protection_type !== 'standard'
                      ? ` ${nt.protection_type.toUpperCase()}`
                      : ''}
                    {nt.is_generator_backed ? ' · GEN-BACKED' : ''})
                  </td>
                  <td className="border border-black px-2 py-1.5 text-[11px]">
                    {nt.notes || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>

          {upgrade.split_fixtures.length > 0 && (
            <div>
              <div className="break-after-avoid text-xs font-bold uppercase mb-1">
                Split-Circuit Fixture Assignments
              </div>
              <ul className="list-disc pl-5 text-[11px] space-y-0.5">
                {upgrade.split_fixtures.map((sf) => {
                  const tgt = sf.assigned_target_breaker_id
                    ? targetMap.get(sf.assigned_target_breaker_id)
                    : undefined;
                  return (
                    <li key={sf.fixture_id} className="break-inside-avoid">
                      <strong>{sf.fixture_name}</strong> ({sf.floor_name}
                      {sf.room_name ? ` / ${sf.room_name}` : ''}) from{' '}
                      {sourceMap.get(sf.source_breaker_id)?.label || sf.source_breaker_label} →{' '}
                      {tgt
                        ? `#${formatSlotSummary(tgt.slots)} ${tgt.label || 'Unnamed'}`
                        : 'Unassigned'}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {accessoriesList.length > 0 && (
            <div>
              <div className="break-after-avoid text-xs font-bold uppercase mb-1">
                Panel Accessories &amp; Equipment ({accessoriesList.length})
              </div>
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse border border-black text-left text-xs">
                <thead>
                  <tr className="break-inside-avoid bg-slate-200 text-[11px] uppercase print:[-webkit-print-color-adjust:exact] print:[print-color-adjust:exact]">
                    <th className="w-32 border border-black px-2 py-1 text-center">Status</th>
                    <th className="border border-black px-2 py-1">Accessory</th>
                    <th className="border border-black px-2 py-1">Type</th>
                    <th className="border border-black px-2 py-1">Fed By / Details</th>
                  </tr>
                </thead>
                <tbody>
                  {accessoriesList.map(({ kind, item }) => {
                    let fedText: string | null = null;
                    let fromOldText: string | null = null;

                    if (kind === 'not_transferred') {
                      const oldBreaker = item.breaker_id
                        ? sourceMap.get(item.breaker_id)
                        : undefined;
                      fedText = oldBreaker
                        ? `Was fed by #${formatSlotSummary(oldBreaker.slots)} ${oldBreaker.label || 'Unnamed'}`
                        : item.breaker_label
                          ? `Was fed by ${item.breaker_label}`
                          : null;
                    } else {
                      const tgtBreaker = item.breaker_id
                        ? targetMap.get(item.breaker_id)
                        : undefined;
                      fedText = tgtBreaker
                        ? `${kind === 'carry_over' ? 'Target' : 'Fed by'}: #${formatSlotSummary(tgtBreaker.slots)} ${tgtBreaker.label || 'Unnamed'}`
                        : item.breaker_label
                          ? `${kind === 'carry_over' ? 'Target' : 'Fed by'}: ${item.breaker_label}`
                          : null;

                      if (kind === 'carry_over' && item.source_accessory_id) {
                        const sourceAcc = sourceAccessoryMap.get(item.source_accessory_id);
                        const sourceBreaker = sourceAcc?.breaker_id
                          ? sourceMap.get(sourceAcc.breaker_id)
                          : undefined;
                        fromOldText = sourceBreaker
                          ? `From old: #${formatSlotSummary(sourceBreaker.slots)} ${sourceBreaker.label || 'Unnamed'}`
                          : sourceAcc?.breaker_label
                            ? `From old: ${sourceAcc.breaker_label}`
                            : null;
                      }
                    }

                    const details = [
                      fromOldText,
                      fedText,
                      item.health_status !== 'unknown'
                        ? `Health: ${item.health_status.toUpperCase()}`
                        : null,
                      item.notes || null,
                    ]
                      .filter(Boolean)
                      .join(' · ');

                    return (
                      <tr key={`${kind}-${item.id}`} className="break-inside-avoid align-top">
                        <td className="border border-black px-2 py-1.5 text-center">
                          <span
                            className={`inline-block whitespace-nowrap rounded-xs border border-black px-1.5 py-0.5 text-[10px] font-bold uppercase print:[-webkit-print-color-adjust:exact] print:[print-color-adjust:exact] ${
                              kind === 'carry_over'
                                ? 'bg-amber-100'
                                : kind === 'new'
                                  ? 'bg-emerald-100'
                                  : 'bg-slate-200'
                            }`}
                          >
                            {kind === 'carry_over'
                              ? 'CARRY OVER'
                              : kind === 'new'
                                ? 'NEW'
                                : 'NOT TRANSFERRED'}
                          </span>
                        </td>
                        <td className="border border-black px-2 py-1.5">
                          <strong>{item.name}</strong>
                          {(item.manufacturer || item.model_number) && (
                            <span className="text-[11px] text-slate-700">
                              {' '}
                              — {[item.manufacturer, item.model_number].filter(Boolean).join(' ')}
                            </span>
                          )}
                        </td>
                        <td className="border border-black px-2 py-1.5 text-[11px]">
                          {ACCESSORY_TYPE_LABELS[item.accessory_type] ??
                            item.accessory_type.replace('_', ' ')}
                        </td>
                        <td className="border border-black px-2 py-1.5 text-[11px]">
                          {details || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}

          <div className="break-inside-avoid grid gap-4 sm:grid-cols-2 border-t border-slate-400 pt-3 text-[11px]">
            <div>
              <div className="font-bold uppercase mb-1">NEC Code Checklist</div>
              <ul className="space-y-0.5">
                <li>[{checklist.spd_230_67 ? 'x' : ' '}] Whole-House Type 2 SPD (NEC 230.67)</li>
                <li>[{checklist.ext_disconnect_230_85 ? 'x' : ' '}] Exterior Disconnect / Subpanel N/G Isolation (NEC 230.85)</li>
                <li>[{checklist.grounding_rods ? 'x' : ' '}] Grounding Electrode System &amp; Bonding</li>
                <li>[{checklist.permit_pulled ? 'x' : ' '}] Utility / AHJ Permit &amp; Inspection</li>
              </ul>
            </div>
            <div>
              <div className="font-bold uppercase mb-1">Electrician Notes</div>
              <p className="whitespace-pre-wrap text-slate-700">
                {upgrade.electrician_notes || 'No additional notes.'}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
