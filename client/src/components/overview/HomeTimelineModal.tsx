import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, Printer, X } from 'lucide-react';
import { getTimeline } from '../../api/systemPins';
import { TimelineEvent, TimelineEventType } from '../../types/systemPin';
import { formatCurrencyCents } from '../../utils/format';
import { Modal } from '../ui/Modal';

interface HomeTimelineModalProps {
  onNavigate: (targetKind: TimelineEvent['target_kind'], targetId: string) => void;
  onClose: () => void;
}

const EVENT_TYPE_LABELS: Record<TimelineEventType, string> = {
  maintenance: 'Maintenance',
  project: 'Projects',
  upgrade: 'Upgrades',
  asset: 'Assets',
  document: 'Documents',
};

const ALL_TYPES = Object.keys(EVENT_TYPE_LABELS) as TimelineEventType[];

export function HomeTimelineModal({ onNavigate, onClose }: HomeTimelineModalProps) {
  const titleId = useId();
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [knownYears, setKnownYears] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const requestSeqRef = useRef(0);

  const load = useCallback(async (nextType: string, nextYear: string) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const items = await getTimeline({
        event_type: nextType || undefined,
        year: nextYear || undefined,
      });
      if (seq !== requestSeqRef.current) return;
      setEvents(items);
      setKnownYears((prev) => {
        const set = new Set(prev);
        for (const ev of items) {
          if (ev.date.length >= 4) set.add(ev.date.slice(0, 4));
        }
        return Array.from(set).sort((a, b) => b.localeCompare(a));
      });
    } catch {
      if (seq === requestSeqRef.current) {
        setError('Failed to load home timeline.');
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(typeFilter, yearFilter);
  }, [load, typeFilter, yearFilter]);

  function renderTimelineList(printable: boolean) {
    if (events.length === 0) {
      return <p className="py-8 text-center text-xs text-slate-500">No history events match.</p>;
    }
    return (
      <div className={printable ? 'divide-y divide-slate-200' : 'divide-y divide-slate-200 dark:divide-slate-800'}>
        {events.map((ev) => (
          <div key={ev.id} className="flex break-inside-avoid items-start justify-between gap-3 py-2.5 text-xs">
            <div className="flex min-w-0 items-start gap-3">
              <span className="w-20 shrink-0 font-mono text-[11px] text-slate-500">
                {ev.date || '—'}
              </span>
              <div className="min-w-0">
                {printable ? (
                  <div className="font-semibold text-black">{ev.title}</div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate(ev.target_kind, ev.target_id);
                      onClose();
                    }}
                    className="text-left font-semibold hover:text-amber-600 dark:hover:text-amber-400"
                  >
                    {ev.title}
                  </button>
                )}
                <div className={printable ? 'text-[11px] text-slate-600' : 'text-[11px] text-slate-500 dark:text-slate-400'}>
                  {ev.subtitle}
                </div>
              </div>
            </div>
            {ev.cost_cents != null && (
              <span className="shrink-0 font-mono text-[11px] font-medium">
                {formatCurrencyCents(ev.cost_cents)}
              </span>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <>
      <Modal titleId={titleId} onClose={onClose} maxWidthClass="max-w-3xl">
        <div className="no-print mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-amber-500" />
            <h2 id={titleId} className="text-base font-semibold">
              Home Timeline
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || Boolean(error)}
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Summary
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

        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setTypeFilter('')}
            className={`rounded-full px-2.5 py-1 font-medium ${
              typeFilter === ''
                ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
            }`}
          >
            All
          </button>
          {ALL_TYPES.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTypeFilter(t)}
              className={`rounded-full px-2.5 py-1 font-medium ${
                typeFilter === t
                  ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
              }`}
            >
              {EVENT_TYPE_LABELS[t]}
            </button>
          ))}
          {knownYears.length > 0 && (
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="ml-auto rounded-lg border border-slate-300 bg-white px-2.5 py-1 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Years</option>
              {knownYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          )}
        </div>

        {loading ? (
          <p className="py-10 text-center text-xs text-slate-500">Loading timeline...</p>
        ) : error ? (
          <p className="text-xs text-red-500">{error}</p>
        ) : (
          <div className="max-h-[60vh] overflow-y-auto pr-1">{renderTimelineList(false)}</div>
        )}
      </Modal>

      {!loading &&
        !error &&
        createPortal(
          <div className="print-only bg-white p-6 text-black">
            <h3 className="mb-1 break-after-avoid text-lg font-bold">Home Ops — History Timeline</h3>
            <p className="mb-4 break-after-avoid text-xs text-slate-600">
              {yearFilter ? `Year: ${yearFilter} · ` : ''}
              {typeFilter ? `Category: ${typeFilter} · ` : ''}
              {events.length} events
            </p>
            {renderTimelineList(true)}
          </div>,
          document.body
        )}
    </>
  );
}
