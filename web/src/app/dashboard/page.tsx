'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Shield,
  Plus,
  LogOut,
  FolderLock,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  HardDrive,
  Loader2,
  ArrowRight,
  Copy,
  Check,
} from 'lucide-react';

interface SessionUser {
  id: string;
  username: string;
  full_name: string;
  role: 'officer' | 'cyber' | 'court';
}

interface CaseSummary {
  id: string;
  case_code: string;
  pairing_code: string;
  title: string;
  description: string;
  status: string;
  created_at: string;
  evidence_files: { id: string; file_size: number; tamper_verified: boolean }[];
  case_shards: { role: string; submitted_for_unlock: boolean }[];
}

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadCases = useCallback(async () => {
    const res = await fetch('/api/cases');
    if (res.ok) {
      const data = await res.json();
      setCases(data.cases || []);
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
          loadCases().finally(() => setLoading(false));
        }
      });
  }, [router, loadCases]);

  // Live refresh every 4 seconds so .exe uploads appear automatically
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(loadCases, 4000);
    return () => clearInterval(interval);
  }, [user, loadCases]);

  async function handleCreateCase(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await fetch('/api/cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, description }),
      });
      if (res.ok) {
        setTitle('');
        setDescription('');
        setShowNew(false);
        await loadCases();
      }
    } finally {
      setCreating(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/');
  }

  function copyCode(code: string, id: string) {
    navigator.clipboard.writeText(code);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  }

  if (loading || !user) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
      </main>
    );
  }

  const roleColors: Record<string, string> = {
    officer: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    cyber: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    court: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  };

  const statusBadge = (status: string) => {
    switch (status) {
      case 'TAMPER_ALERT':
        return 'bg-red-500/15 text-red-300 border-red-500/40';
      case 'UNLOCKED_IN_COURT':
        return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
      case 'TRANSFERRED_TO_COURT':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
      case 'SEIZING':
        return 'bg-sky-500/15 text-sky-300 border-sky-500/40 animate-pulse';
      default:
        return 'bg-slate-800 text-slate-300 border-slate-700';
    }
  };

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/70 backdrop-blur sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Shield className="w-6 h-6 text-emerald-400" />
            <div>
              <h1 className="font-bold text-base leading-tight">AstraPass Forensic Vault</h1>
              <p className="text-xs text-slate-400">Zero-Trust Digital Evidence Chain of Custody</p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right hidden sm:block">
              <p className="text-sm font-medium">{user.full_name}</p>
              <span
                className={`inline-block text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                  roleColors[user.role]
                }`}
              >
                {user.role} account
              </span>
            </div>
            <button
              onClick={handleLogout}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
              title="Switch Account / Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-6 py-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">Evidence Vault Cases</h2>
            <p className="text-sm text-slate-400">
              Live sync active · Pair the Crime-Scene Collector `.exe` using any open case code.
            </p>
          </div>
          <button
            onClick={() => setShowNew(!showNew)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold transition"
          >
            <Plus className="w-4 h-4" />
            Initiate New Seizure Case
          </button>
        </div>

        {showNew && (
          <form
            onSubmit={handleCreateCase}
            className="mb-8 p-6 rounded-2xl bg-slate-900 border border-emerald-500/30 space-y-4"
          >
            <h3 className="font-semibold text-emerald-300">
              New Forensic Case (Generates 256-bit Key + 2-of-3 Shamir Shards)
            </h3>
            <div className="grid sm:grid-cols-2 gap-4">
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Case Title (e.g., Sector 18 Laptop Seizure)"
                className="px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
              />
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Location / Suspect Device Notes (optional)"
                className="px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNew(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 text-sm text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold disabled:opacity-50"
              >
                {creating ? 'Generating Shards...' : 'Create Case & Pairing Code'}
              </button>
            </div>
          </form>
        )}

        {cases.length === 0 ? (
          <div className="text-center py-16 bg-slate-900/50 border border-dashed border-slate-800 rounded-2xl">
            <FolderLock className="w-10 h-10 text-slate-600 mx-auto mb-3" />
            <p className="text-slate-300 font-medium">No forensic cases yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Click &quot;Initiate New Seizure Case&quot; to generate a 6-digit pairing code for the `.exe`.
            </p>
          </div>
        ) : (
          <div className="grid gap-4">
            {cases.map((c) => {
              const totalBytes = c.evidence_files.reduce((acc, f) => acc + Number(f.file_size), 0);
              const submittedShards = c.case_shards.filter((s) => s.submitted_for_unlock).length;
              const anyTampered = c.evidence_files.some((f) => !f.tamper_verified);

              return (
                <div
                  key={c.id}
                  className="p-5 rounded-2xl bg-slate-900 border border-slate-800 hover:border-slate-700 transition flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-mono text-xs text-emerald-400 font-semibold">
                        {c.case_code}
                      </span>
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${statusBadge(
                          c.status
                        )}`}
                      >
                        {c.status.replaceAll('_', ' ')}
                      </span>
                      {anyTampered && (
                        <span className="inline-flex items-center gap-1 text-xs text-red-400 font-semibold">
                          <AlertTriangle className="w-3.5 h-3.5" /> Hash Mismatch
                        </span>
                      )}
                    </div>

                    <h3 className="text-lg font-bold">{c.title}</h3>
                    {c.description && <p className="text-xs text-slate-400">{c.description}</p>}

                    <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <HardDrive className="w-3.5 h-3.5 text-slate-500" />
                        {c.evidence_files.length} files ({(totalBytes / (1024 * 1024)).toFixed(2)} MB)
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                        Shamir Unlock: {submittedShards}/2 shards
                      </span>
                      {c.status === 'UNLOCKED_IN_COURT' && (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Ready for Court Inspection
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {(c.status === 'OPEN' || c.status === 'SEIZING') && (
                      <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800">
                        <div>
                          <p className="text-[10px] uppercase text-slate-500">EXE Pairing Code</p>
                          <p className="font-mono text-sm font-bold tracking-widest text-emerald-300">
                            {c.pairing_code}
                          </p>
                        </div>
                        <button
                          onClick={() => copyCode(c.pairing_code, c.id)}
                          className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400"
                          title="Copy pairing code"
                        >
                          {copiedId === c.id ? (
                            <Check className="w-4 h-4 text-emerald-400" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    )}

                    <Link
                      href={`/cases/${c.id}`}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sm font-medium transition"
                    >
                      Open Case Vault
                      <ArrowRight className="w-4 h-4" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
