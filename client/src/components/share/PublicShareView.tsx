import { useEffect, useState } from 'react';
import { ArrowLeft, Cpu, PhoneCall, Printer, ShieldAlert } from 'lucide-react';
import { PublicShareData, getPublicShare } from '../../api/admin';
import { ApiError } from '../../api/client';

interface PublicShareViewProps {
  token: string;
  onExit: () => void;
}

export function PublicShareView({ token, onExit }: PublicShareViewProps) {
  const [data, setData] = useState<PublicShareData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getPublicShare(token)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof ApiError ? err.message : 'Share link not found or expired.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-xs text-slate-500">
        Loading shared reference sheet...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 px-4 text-center text-slate-900">
        <ShieldAlert className="mb-3 h-10 w-10 text-red-500" />
        <h1 className="text-lg font-semibold">Link Unavailable</h1>
        <p className="mt-1 max-w-md text-xs text-slate-600">
          {error ?? 'This share link is invalid, expired, or has been revoked.'}
        </p>
        <button
          type="button"
          onClick={onExit}
          className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 py-8 px-4 text-slate-900 print:min-h-0 print:bg-white print:p-0">
      <div className="print-sheet mx-auto max-w-4xl space-y-6 rounded-2xl border border-slate-300 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-slate-900 pb-4">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-red-600">
              Home Ops · Read-Only{' '}
              {data.scope === 'contractor' ? 'Contractor Directory' : 'Emergency Sheet'}
            </div>
            <h1 className="mt-1 text-2xl font-bold">{data.label}</h1>
            {data.expires_at && (
              <p className="mt-0.5 text-xs text-slate-500">
                Expires {data.expires_at.slice(0, 10)}
              </p>
            )}
          </div>
          <div className="no-print flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-100"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Sign In
            </button>
          </div>
        </div>

        <section>
          <h2 className="mb-2 flex break-after-avoid items-center gap-1.5 text-sm font-bold uppercase tracking-wide text-red-700">
            <ShieldAlert className="h-4 w-4" />
            Emergency Shutoffs
          </h2>
          {data.shutoff_pins.length === 0 ? (
            <p className="text-xs text-slate-500">No emergency shutoff pins recorded.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {data.shutoff_pins.map((pin) => (
                <div key={pin.id} className="break-inside-avoid rounded-lg border border-red-200 bg-red-50/40 p-3 text-xs">
                  <div className="font-semibold text-slate-900">{pin.name}</div>
                  <div className="text-[11px] text-slate-600">
                    {pin.floor_name}
                    {pin.room_name ? ` · ${pin.room_name}` : ''} · {pin.system_layer.toUpperCase()}
                  </div>
                  {pin.notes && <div className="mt-1 text-[11px] text-slate-700">{pin.notes}</div>}
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h2 className="mb-2 flex break-after-avoid items-center gap-1.5 text-sm font-bold uppercase tracking-wide text-slate-800">
            <Cpu className="h-4 w-4" />
            Main Electrical Disconnects
          </h2>
          {data.main_panels.length === 0 ? (
            <p className="text-xs text-slate-500">No active main panels recorded.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {data.main_panels.map((p) => (
                <div key={p.id} className="break-inside-avoid rounded-lg border border-slate-200 p-3 text-xs">
                  <div className="font-semibold">{p.name}</div>
                  <div className="text-[11px] text-slate-600">
                    {p.location || 'Location not specified'} ·{' '}
                    {p.main_amperage ? `${p.main_amperage}A` : 'Unknown amps'} · {p.voltage}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h2 className="mb-2 flex break-after-avoid items-center gap-1.5 text-sm font-bold uppercase tracking-wide text-slate-800">
            <PhoneCall className="h-4 w-4" />
            Emergency Trade Contacts
          </h2>
          {data.emergency_vendors.length === 0 ? (
            <p className="text-xs text-slate-500">No emergency contractors listed.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {data.emergency_vendors.map((v) => (
                <div key={v.id} className="break-inside-avoid rounded-lg border border-slate-200 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{v.name}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-slate-600">
                      {v.trade}
                    </span>
                  </div>
                  {v.phone && <div className="mt-1 font-mono text-[11px]">{v.phone}</div>}
                  {v.email && <div className="text-[11px] text-slate-600">{v.email}</div>}
                  {v.license_number && (
                    <div className="text-[10px] text-slate-500">Lic: {v.license_number}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {data.scope === 'contractor' && data.panels.length > 0 && (
          <section className="space-y-4">
            <h2 className="break-after-avoid border-t border-slate-200 pt-4 text-sm font-bold uppercase tracking-wide text-slate-800">
              Active Panel Breaker Directories
            </h2>
            {data.panels.map((panel) => (
              <div key={panel.id} className="overflow-hidden rounded-lg border border-slate-200 print:overflow-visible">
                <div className="flex break-after-avoid flex-wrap justify-between gap-2 bg-slate-100 px-3 py-2 text-xs font-semibold">
                  <span>{panel.name}</span>
                  <span className="font-normal text-slate-600">
                    {panel.location || 'Unspecified'} ·{' '}
                    {panel.main_amperage ? `${panel.main_amperage}A` : '—'} · {panel.voltage}
                  </span>
                </div>
                {panel.breakers.length === 0 ? (
                  <p className="p-3 text-xs text-slate-500">No breakers listed.</p>
                ) : (
                  <table className="w-full text-left text-[11px]">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3 py-1.5">Slots</th>
                        <th className="px-3 py-1.5">Circuit</th>
                        <th className="px-3 py-1.5">Amps / Poles</th>
                        <th className="px-3 py-1.5">Protection</th>
                        <th className="px-3 py-1.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {panel.breakers.map((b, i) => (
                        <tr key={`${panel.id}-${i}`} className="break-inside-avoid">
                          <td className="px-3 py-1.5 font-mono">{b.slots_summary || '—'}</td>
                          <td className="px-3 py-1.5 font-medium">
                            {b.label || '(Unlabeled)'}
                            {b.is_generator_backed && (
                              <span className="ml-1.5 rounded bg-emerald-100 px-1 py-0.5 text-[9px] text-emerald-700">
                                GEN
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-1.5 font-mono">
                            {b.amperage ? `${b.amperage}A` : '—'} / {b.poles}P
                          </td>
                          <td className="px-3 py-1.5 uppercase">{b.protection_type}</td>
                          <td className="px-3 py-1.5">{b.is_on ? 'ON' : 'OFF'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
