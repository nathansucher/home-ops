import { FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Edit2, Globe, Mail, Phone, Plus, Trash2, X } from 'lucide-react';
import {
  createVendor,
  deleteVendor,
  listVendors,
  updateVendor,
} from '../../api/assets';
import { ApiError } from '../../api/client';
import { VENDOR_TRADE_LABELS, Vendor, VendorTrade } from '../../types/asset';
import { Modal } from '../ui/Modal';

const TRADES = Object.keys(VENDOR_TRADE_LABELS) as VendorTrade[];

function safeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

interface VendorsViewProps {
  readOnly?: boolean;
  initialVendorId?: string | null;
  jumpNonce?: number | null;
  onJumpConsumed?: (nonce: number) => void;
}

export function VendorsView({
  readOnly = false,
  initialVendorId = null,
  jumpNonce = null,
  onJumpConsumed,
}: VendorsViewProps) {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tradeFilter, setTradeFilter] = useState('');
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Vendor | null>(null);
  const [showModal, setShowModal] = useState(false);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const pendingScrollIdRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const items = await listVendors();
      setVendors(items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load vendors.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(
    () => (tradeFilter ? vendors.filter((v) => v.trade === tradeFilter) : vendors),
    [vendors, tradeFilter]
  );

  useEffect(() => {
    if (initialVendorId && jumpNonce != null) {
      const filtersAlreadyClear = tradeFilter === '';
      setTradeFilter('');
      setHighlightedId(initialVendorId);
      const existingEl = itemRefs.current.get(initialVendorId);
      if (filtersAlreadyClear && !loading && existingEl) {
        existingEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        pendingScrollIdRef.current = null;
      } else {
        pendingScrollIdRef.current = initialVendorId;
      }
      onJumpConsumed?.(jumpNonce);
    }
  }, [initialVendorId, jumpNonce, onJumpConsumed, tradeFilter, loading]);

  useEffect(() => {
    if (loading || !pendingScrollIdRef.current) return;
    const el = itemRefs.current.get(pendingScrollIdRef.current);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      pendingScrollIdRef.current = null;
    } else if (tradeFilter === '') {
      pendingScrollIdRef.current = null;
    }
  }, [loading, filtered, tradeFilter]);

  async function handleDelete(v: Vendor) {
    if (!window.confirm(`Delete vendor "${v.name}"?`)) return;
    try {
      await deleteVendor(v.id);
      setVendors((prev) => prev.filter((x) => x.id !== v.id));
      setHighlightedId((prev) => (prev === v.id ? null : prev));
      if (pendingScrollIdRef.current === v.id) {
        pendingScrollIdRef.current = null;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete vendor.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Vendors &amp; Contractors</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Directory of electricians, plumbers, HVAC techs, and inspectors.
          </p>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setShowModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Vendor
          </button>
        )}
      </div>

      <select
        value={tradeFilter}
        onChange={(e) => setTradeFilter(e.target.value)}
        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-900"
      >
        <option value="">All Trades</option>
        {TRADES.map((t) => (
          <option key={t} value={t}>
            {VENDOR_TRADE_LABELS[t]}
          </option>
        ))}
      </select>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      {loading ? (
        <p className="py-8 text-center text-xs text-slate-500">Loading vendors...</p>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900/60">
          No vendors saved yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((v) => (
            <div
              key={v.id}
              ref={(el) => {
                if (el) itemRefs.current.set(v.id, el);
                else itemRefs.current.delete(v.id);
              }}
              className={`rounded-xl border bg-white p-4 text-xs dark:bg-slate-900 ${
                highlightedId === v.id
                  ? 'border-amber-500 ring-2 ring-amber-500/40'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold">{v.name}</div>
                  <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                    {VENDOR_TRADE_LABELS[v.trade]}
                    {v.license_number ? ` · Lic #${v.license_number}` : ''}
                  </div>
                </div>
                {!readOnly && (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(v);
                        setShowModal(true);
                      }}
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                      title="Edit"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(v)}
                      className="rounded p-1 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-3 space-y-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                {v.phone && (
                  <a href={`tel:${v.phone}`} className="flex items-center gap-1.5 hover:underline">
                    <Phone className="h-3 w-3 text-slate-400" />
                    {v.phone}
                  </a>
                )}
                {v.email && (
                  <a
                    href={`mailto:${v.email}`}
                    className="flex items-center gap-1.5 hover:underline"
                  >
                    <Mail className="h-3 w-3 text-slate-400" />
                    {v.email}
                  </a>
                )}
                {v.website &&
                  (() => {
                    const href = safeHttpUrl(v.website);
                    return href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1.5 hover:underline"
                      >
                        <Globe className="h-3 w-3 text-slate-400" />
                        {v.website}
                      </a>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <Globe className="h-3 w-3 text-slate-400" />
                        {v.website}
                      </div>
                    );
                  })()}
                {v.notes && (
                  <p className="whitespace-pre-wrap pt-1 text-slate-500 dark:text-slate-400">
                    {v.notes}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {showModal && (
        <VendorModal
          vendor={editing}
          onSaved={() => {
            setShowModal(false);
            setEditing(null);
            void load();
          }}
          onClose={() => {
            setShowModal(false);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function VendorModal({
  vendor,
  onSaved,
  onClose,
}: {
  vendor: Vendor | null;
  onSaved: () => void;
  onClose: () => void;
}) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [name, setName] = useState(vendor?.name ?? '');
  const [trade, setTrade] = useState<VendorTrade>(vendor?.trade ?? 'electrical');
  const [phone, setPhone] = useState(vendor?.phone ?? '');
  const [email, setEmail] = useState(vendor?.email ?? '');
  const [website, setWebsite] = useState(vendor?.website ?? '');
  const [licenseNumber, setLicenseNumber] = useState(vendor?.license_number ?? '');
  const [notes, setNotes] = useState(vendor?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('Vendor name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    const payload = {
      name: name.trim(),
      trade,
      phone: phone.trim(),
      email: email.trim(),
      website: website.trim(),
      license_number: licenseNumber.trim(),
      notes: notes.trim(),
    };
    try {
      if (vendor) await updateVendor(vendor.id, payload);
      else await createVendor(payload);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save vendor.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal titleId={titleId} onClose={onClose} preventClose={saving} maxWidthClass="max-w-lg">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-base font-semibold">
          {vendor ? 'Edit Vendor' : 'Add Vendor'}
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

      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-name`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Name *
            </label>
            <input
              id={`${baseId}-name`}
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-trade`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Trade
            </label>
            <select
              id={`${baseId}-trade`}
              value={trade}
              onChange={(e) => setTrade(e.target.value as VendorTrade)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            >
              {TRADES.map((t) => (
                <option key={t} value={t}>
                  {VENDOR_TRADE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-phone`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Phone
            </label>
            <input
              id={`${baseId}-phone`}
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-email`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Email
            </label>
            <input
              id={`${baseId}-email`}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${baseId}-website`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              Website
            </label>
            <input
              id={`${baseId}-website`}
              type="text"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              placeholder="example.com"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-license`} className="mb-1 block font-medium text-slate-700 dark:text-slate-300">
              License #
            </label>
            <input
              id={`${baseId}-license`}
              type="text"
              value={licenseNumber}
              onChange={(e) => setLicenseNumber(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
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
            {saving ? 'Saving...' : 'Save Vendor'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
