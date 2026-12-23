'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Users,
  UserPlus,
  Upload,
  Trash2,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  ScanFace,
  X,
} from 'lucide-react';
import { WATCHLIST_CATEGORIES, type WatchlistPerson } from '@/lib/watchlist';

interface SessionUser {
  id: string;
  username: string;
  full_name: string;
  role: 'officer' | 'cyber' | 'court';
}

async function resizePhotoToJpegBase64(file: File, maxDim = 512): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image file.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable in this browser.');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function WatchlistPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [people, setPeople] = useState<WatchlistPerson[]>([]);
  const [loading, setLoading] = useState(true);

  const [fullName, setFullName] = useState('');
  const [alias, setAlias] = useState('');
  const [category, setCategory] = useState<string>('Suspect');
  const [idNumber, setIdNumber] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoFileName, setPhotoFileName] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadPeople = useCallback(async () => {
    const res = await fetch('/api/watchlist');
    if (res.ok) {
      const data = await res.json();
      setPeople(data.people || []);
    }
  }, []);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data?.authenticated) {
          router.replace('/');
        } else {
          setUser(data.user);
          loadPeople().finally(() => setLoading(false));
        }
      });
  }, [router, loadPeople]);

  async function handlePhotoSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBanner(null);
    try {
      const dataUrl = await resizePhotoToJpegBase64(file, 512);
      setPhotoDataUrl(dataUrl);
      setPhotoFileName(file.name);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to process image.',
      });
    }
  }

  async function handleRegisterPerson(e: React.FormEvent) {
    e.preventDefault();
    if (!fullName.trim()) {
      setBanner({ type: 'err', text: 'Full name is required.' });
      return;
    }
    if (!photoDataUrl) {
      setBanner({ type: 'err', text: 'Please upload a clear front-facing photo.' });
      return;
    }

    setSubmitting(true);
    setBanner(null);
    try {
      const res = await fetch('/api/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: fullName.trim(),
          alias: alias.trim(),
          category,
          idNumber: idNumber.trim(),
          phone: phone.trim(),
          address: address.trim(),
          notes: notes.trim(),
          photoBase64: photoDataUrl,
          photoMimeType: 'image/jpeg',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to register person.');

      setFullName('');
      setAlias('');
      setCategory('Suspect');
      setIdNumber('');
      setPhone('');
      setAddress('');
      setNotes('');
      setPhotoDataUrl(null);
      setPhotoFileName(null);
      setBanner({
        type: 'ok',
        text: `${data.person.full_name} added to the People Watchlist. Future image uploads will automatically check for matches.`,
      });
      await loadPeople();
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Registration failed.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(person: WatchlistPerson) {
    if (!window.confirm(`Remove "${person.full_name}" from the watchlist?`)) return;

    setDeletingId(person.id);
    setBanner(null);
    try {
      const res = await fetch(`/api/watchlist/${person.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to remove person.');
      setPeople((prev) => prev.filter((p) => p.id !== person.id));
      setBanner({ type: 'ok', text: `${person.full_name} removed from watchlist.` });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Delete failed.',
      });
    } finally {
      setDeletingId(null);
    }
  }

  function categoryBadge(cat: string): string {
    switch (cat) {
      case 'Wanted':
      case 'Suspect':
        return 'bg-red-500/15 text-red-300 border-red-500/40';
      case 'Person of Interest':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
      case 'Missing':
        return 'bg-purple-500/15 text-purple-300 border-purple-500/40';
      default:
        return 'bg-sky-500/15 text-sky-300 border-sky-500/40';
    }
  }

  if (loading || !user) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 pb-16">
      <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-2 text-xs text-slate-400 hover:text-slate-200"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Vault Dashboard
        </Link>

        <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
              <ScanFace className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">People Watchlist Database</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Register persons of interest with a reference photo. Seized images and PDF/Office embedded images are automatically checked against this list via Gemini Vision.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-300 shrink-0">
            <Users className="w-3.5 h-3.5" />
            {people.length} registered
          </span>
        </div>

        {banner && (
          <div
            className={`p-4 rounded-xl border text-sm flex items-center gap-3 ${
              banner.type === 'err'
                ? 'bg-red-500/10 border-red-500/40 text-red-300'
                : 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
            }`}
          >
            {banner.type === 'err' ? (
              <ShieldAlert className="w-5 h-5 shrink-0" />
            ) : (
              <ShieldCheck className="w-5 h-5 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {/* Register Person Form */}
        <form
          onSubmit={handleRegisterPerson}
          className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-5"
        >
          <h2 className="font-bold text-base flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-emerald-400" />
            Register New Person
          </h2>

          <div className="grid lg:grid-cols-3 gap-6">
            {/* Photo Upload */}
            <div className="space-y-2">
              <label className="block text-xs uppercase tracking-wider text-slate-400">
                Reference Photo *
              </label>
              <div className="relative rounded-xl border border-dashed border-slate-700 bg-slate-950 p-4 flex flex-col items-center justify-center min-h-[210px] text-center">
                {photoDataUrl ? (
                  <>
                    <img
                      src={photoDataUrl}
                      alt="Reference preview"
                      className="w-36 h-36 object-cover rounded-xl border border-slate-700"
                    />
                    <p className="text-[11px] text-slate-400 mt-2 truncate max-w-full font-mono">
                      {photoFileName}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPhotoDataUrl(null);
                        setPhotoFileName(null);
                      }}
                      className="absolute top-2 right-2 p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                      title="Remove photo"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  <label className="cursor-pointer flex flex-col items-center gap-2">
                    <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                      <Upload className="w-5 h-5 text-emerald-400" />
                    </div>
                    <span className="text-xs font-semibold text-slate-200">
                      Upload Clear Face Photo
                    </span>
                    <span className="text-[11px] text-slate-500">
                      JPG, PNG, or WebP · Front-facing, well-lit
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handlePhotoSelect}
                      className="hidden"
                    />
                  </label>
                )}
              </div>
            </div>

            {/* Person Details */}
            <div className="lg:col-span-2 grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g., Arjun Mehta"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Alias / Known As
                </label>
                <input
                  type="text"
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  placeholder="Optional nickname or handle"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                >
                  {WATCHLIST_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  ID / Reference Number
                </label>
                <input
                  type="text"
                  value={idNumber}
                  onChange={(e) => setIdNumber(e.target.value)}
                  placeholder="e.g., Case ID, Passport, or Govt ID"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Phone Number
                </label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Optional contact number"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Address / Last Known Location
                </label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Optional location details"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Case Notes / Details
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Relevant background, FIR reference, distinguishing features, etc."
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-sm font-semibold transition"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <UserPlus className="w-4 h-4" />
              )}
              {submitting ? 'Saving Person...' : 'Add Person to Watchlist'}
            </button>
          </div>
        </form>

        {/* Registered People List */}
        <section className="space-y-4">
          <h2 className="font-bold text-base flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-400" />
            Registered Persons ({people.length})
          </h2>

          {people.length === 0 ? (
            <div className="text-center py-12 bg-slate-900/50 border border-dashed border-slate-800 rounded-2xl">
              <ScanFace className="w-9 h-9 text-slate-600 mx-auto mb-2" />
              <p className="text-sm text-slate-300 font-medium">No people registered yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Use the form above to add a photo and details. New evidence uploads check up to the 12 most recent entries.
              </p>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-4">
              {people.map((p) => (
                <div
                  key={p.id}
                  className="p-4 rounded-2xl bg-slate-900 border border-slate-800 flex gap-4"
                >
                  <img
                    src={p.photoUrl || `/api/watchlist/${p.id}/photo`}
                    alt={p.full_name}
                    className="w-24 h-24 rounded-xl object-cover border border-slate-700 shrink-0 bg-slate-950"
                  />
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="font-bold text-base truncate">{p.full_name}</h3>
                        {p.alias && (
                          <p className="text-xs text-slate-400 truncate">Alias: {p.alias}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDelete(p)}
                        disabled={deletingId === p.id}
                        className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/25 border border-red-500/30 text-red-300 disabled:opacity-40 shrink-0 transition"
                        title="Remove from watchlist"
                      >
                        {deletingId === p.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    <span
                      className={`inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${categoryBadge(
                        p.category
                      )}`}
                    >
                      {p.category}
                    </span>

                    <div className="text-[11px] text-slate-300 space-y-0.5 pt-1">
                      {p.id_number && (
                        <p>
                          <span className="text-slate-500">ID:</span>{' '}
                          <span className="font-mono">{p.id_number}</span>
                        </p>
                      )}
                      {p.phone && (
                        <p>
                          <span className="text-slate-500">Phone:</span> {p.phone}
                        </p>
                      )}
                      {p.address && (
                        <p>
                          <span className="text-slate-500">Location:</span> {p.address}
                        </p>
                      )}
                      {p.notes && <p className="text-slate-400 pt-0.5">{p.notes}</p>}
                    </div>

                    <p className="text-[10px] text-slate-500 pt-1">
                      Added by {p.added_by || 'Authority'} ·{' '}
                      {new Date(p.created_at).toLocaleDateString()}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
