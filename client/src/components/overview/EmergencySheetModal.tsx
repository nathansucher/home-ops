import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Phone, Printer, ShieldAlert, X, Zap } from 'lucide-react';
import { getEmergencySheet } from '../../api/systemPins';
import { VENDOR_TRADE_LABELS } from '../../types/asset';
import {
  EmergencySheet,
  PIN_TYPE_META,
  SYSTEM_LAYER_META,
} from '../../types/systemPin';
import { Modal } from '../ui/Modal';

interface EmergencySheetModalProps {
  onClose: () => void;
}

export function EmergencySheetModal({ onClose }: EmergencySheetModalProps) {
  const titleId = useId();
  const [data, setData] = useState<EmergencySheet | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getEmergencySheet()
      .then((res) => setData(res))
      .catch(() => setError('Failed to load emergency sheet.'))
      .finally(() => setLoading(false));
  }, []);

  function renderContent() {
    if (!data) return null;
    return (
      <div className="space-y-5 text-xs">
        <div className="border-b-2 border-red-600 pb-2">
          <h3 className="text-lg font-bold">Home Emergency Shutoff &amp; Quick-Reference</h3>
          <p className="text-[11px] text-slate-500">
            Keep posted near the main electrical panel or inside the utility closet.
          </p>
        </div>

        <section>
          <h4 className="mb-2 flex break-after-avoid items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-red-600">
            <AlertTriangle className="h-3.5 w-3.5" />
            Emergency Shutoffs ({data.shutoff_pins.length})
          </h4>
          {data.shutoff_pins.length === 0 ? (
            <p className="text-slate-500">
              No shutoff pins flagged yet. In Electrical → Floors, add a Plumbing or HVAC pin and
              check &ldquo;Flag as Emergency Shutoff&rdquo;.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {data.shutoff_pins.map((pin) => (
                <div
                  key={pin.id}
                  className="flex break-inside-avoid gap-3 rounded-lg border border-slate-300 bg-white p-2.5 text-slate-900"
                >
                  {pin.photo_path && (
                    <img
                      src={`/api/uploads/${encodeURIComponent(pin.photo_path)}`}
                      alt={pin.name}
                      className="h-16 w-16 shrink-0 rounded object-cover"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="font-bold">{pin.name}</div>
                    <div className="text-[11px] text-slate-600">
                      {SYSTEM_LAYER_META[pin.system_layer].label} ·{' '}
                      {PIN_TYPE_META[pin.pin_type].label}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Location: {pin.floor_name}
                      {pin.room_name ? ` — ${pin.room_name}` : ''}
                    </div>
                    {pin.notes && <div className="mt-1 text-[11px]">{pin.notes}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h4 className="mb-2 flex break-after-avoid items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-700">
            <Zap className="h-3.5 w-3.5" />
            Main Electrical Service ({data.main_panels.length})
          </h4>
          {data.main_panels.length === 0 ? (
            <p className="text-slate-500">No active main service panels configured.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {data.main_panels.map((p) => (
                <div
                  key={p.id}
                  className="flex break-inside-avoid gap-3 rounded-lg border border-slate-300 bg-white p-2.5 text-slate-900"
                >
                  {p.photo_path && (
                    <img
                      src={`/api/uploads/${encodeURIComponent(p.photo_path)}`}
                      alt={p.name}
                      className="h-16 w-16 shrink-0 rounded object-cover"
                    />
                  )}
                  <div>
                    <div className="font-bold">{p.name}</div>
                    <div className="text-[11px] text-slate-600">
                      {p.main_amperage ? `${p.main_amperage}A · ` : ''}
                      {p.voltage}
                    </div>
                    {p.location && (
                      <div className="text-[11px] text-slate-600">Location: {p.location}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h4 className="mb-2 flex break-after-avoid items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-700">
            <Phone className="h-3.5 w-3.5" />
            Emergency Trade Contacts ({data.emergency_vendors.length})
          </h4>
          {data.emergency_vendors.length === 0 ? (
            <p className="text-slate-500">
              Add electricians, plumbers, HVAC techs, or roofers under Assets → Vendors.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {data.emergency_vendors.map((v) => (
                <div
                  key={v.id}
                  className="break-inside-avoid rounded-lg border border-slate-300 bg-white p-2.5 text-slate-900"
                >
                  <div className="font-bold">{v.name}</div>
                  <div className="text-[11px] text-slate-600">
                    {VENDOR_TRADE_LABELS[v.trade]}
                  </div>
                  {v.phone && <div className="font-mono text-[11px]">{v.phone}</div>}
                  {v.email && <div className="text-[11px] text-slate-600">{v.email}</div>}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  return (
    <>
      <Modal titleId={titleId} onClose={onClose} maxWidthClass="max-w-3xl">
        <div className="no-print mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-red-500" />
            <h2 id={titleId} className="text-base font-semibold">
              Emergency Shutoff Sheet
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!data}
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Sheet
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {loading ? (
          <p className="py-10 text-center text-xs text-slate-500">Loading emergency sheet...</p>
        ) : error ? (
          <p className="text-xs text-red-500">{error}</p>
        ) : (
          <div className="rounded-xl bg-white p-4 text-slate-900">{renderContent()}</div>
        )}
      </Modal>

      {data &&
        createPortal(
          <div className="print-only bg-white p-6 text-black">{renderContent()}</div>,
          document.body
        )}
    </>
  );
}
