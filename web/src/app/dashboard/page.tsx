'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Shield,
  Plus,
  Users,
  HardDrive,
  KeyRound,
  ArrowRight,
  LogOut,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  X,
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
  pairing_code?: string | null;
  title: string;
  description?: string | null;
  status: string;
  created_at?: string;
  file_count?: number;
  total_bytes?: number;
  submitted_shards?: number;
  shards_submitted?: number;
  unlocked_shards?: number;
  evidence_files?: Array<{ file_size?: number | string | null }>;
  key_shards?: Array<{ submitted_for_unlock?: boolean | null }>;
}

function getCaseStats(c: CaseSummary) {
  const fileCount =
    typeof c.file_count === 'number'
      ? c.file_count
      : Array.isArray(c.evidence_files)
      ? c.evidence_files.length
      : 0;

  const totalBytes =
    typeof c.total_bytes === 'number'
      ? c.total_bytes
      : Array.isArray(c.evidence_files)
      ? c.evidence_files.reduce((sum, f) => sum + Number(f.file_size || 0), 0)
      : 0;

  const submittedShards =
    typeof c.submitted_shards === 'number'
      ? c.submitted_shards
      : typeof c.shards_submitted === 'number'
      ? c.shards_submitted
      : typeof c.unlocked_shards === 'number'
      ? c.unlocked_shards
      : Array.isArray(c.key_shards)
      ? c.key_shards.filter((s) => Boolean(s.submitted_for_unlock)).length
      : 0;

  return {
    fileCount,
    totalMB: (totalBytes / (1024 * 1024)).toFixed(2),
    submittedShards,
  };
}

function roleBadgeClasses(role: SessionUser['role']): string {
  switch (role) {
    case 'officer':
      return 'bg-sky-500/15 border-sky-500/40 text-sky-300';
    case 'cyber':
      return 'bg-purple-500/15 border-purple-500/40 text-purple-300';
    case 'court':
      return 'bg-amber-500/15 border-amber-500/40 text-amber-300';
  }
}

function statusBadgeClasses(status: string): string {
  switch (status) {
    case 'TAMPER_ALERT':
      return 'bg-red-500/15 border-red-500/40 text-red-300';
    case 'TRANSFERRED_TO_COURT':
      return 'bg-amber-500/15 border-amber-500/40 text-amber-300';
    case 'UNLOCKED':
      return 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300';
    default:
      return 'bg-slate-800 border-slate-700 text-slate-300';
  }
}

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadCases = useCallback(async () => {
    try {
      const res = await fetch('/api/cases');
      if (!res.ok) return;
      const data = await res.json();
      const rows: CaseSummary[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.cases)
        ? data.cases
        : [];
      setCases(rows);
    } catch {
      // Keep existing list on transient polling errors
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
      })
      .catch(() => {
        router.replace('/');
      });
  }, [router, loadCases]);

  useEffect(() => {
    if (!user) return;
    const t = setInterval(loadCases, 4000);
    return () => clearInterval(t);
  }, [user, loadCases]);

  async function handleCreateCase(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) return;

    setCreating(true);
    setBanner(null);
    try {
      const res = await fetch('/api/cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          description: newDescription.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to initiate seizure case.');
      }

      const created = (data?.case || data) as CaseSummary | undefined;
      setNewTitle('');
      setNewDescription('');
      setShowNew(false);
      setBanner({
        type: 'ok',
        text: created?.pairing_code
          ? `Case ${created.case_code || created.title} created! Collector Pairing Code: ${created.pairing_code}`
          : `Case ${created?.case_code || created?.title || ''} created successfully.`,
      });
      await loadCases();
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to create case.',
      });
    } finally {
      setCreating(false);
    }
  }

  async function handleLogout() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      router.replace('/');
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
      {/* Top Bar */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
              <Shield className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight leading-tight">
                AstraPass Forensic Vault
              </h1>
              <p className="text-[11px] text-slate-400">
                Zero-Trust Digital Evidence Chain of Custody
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-right hidden sm:block">
              <p className="text-sm font-semibold text-slate-100 leading-tight">
                {user.full_name}
              </p>
              <span
                className={`inline-block mt-1 px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase tracking-wider ${roleBadgeClasses(
                  user.role
                )}`}
              >
                {user.role.toUpperCase()} ACCOUNT
              </span>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white transition"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
        {/* Heading & Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">Evidence Vault Cases</h2>
            <p className="text-xs text-slate-400 mt-1">
              Live sync active · Pair the Crime-Scene Collector `.exe` using any open case code.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/watchlist"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sm font-semibold text-slate-100 transition"
            >
              <Users className="w-4 h-4 text-emerald-400" />
              People Watchlist
            </Link>
            <button
              type="button"
              onClick={() => setShowNew(!showNew)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold transition"
            >
              <Plus className="w-4 h-4" />
              Initiate New Seizure Case
            </button>
          </div>
        </div>

        {/* Status Banner */}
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
            <span className="font-medium">{banner.text}</span>
          </div>
        )}

        {/* New Case Form */}
        {showNew && (
          <form
            onSubmit={handleCreateCase}
            className="p-6 rounded-2xl bg-slate-900 border border-slate-800 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold">New Seizure Case</h3>
              <button
                type="button"
                onClick={() => setShowNew(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                aria-label="Close new case form"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Case Title *
                </label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g., Cyber Fraud Workstation Seizure"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Description / Investigation Context
                </label>
                <textarea
                  rows={2}
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="Optional context used by Gemini AI triage when flagging documents and images"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNew(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold transition"
              >
                {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {creating ? 'Creating Case...' : 'Create Case & Generate Code'}
              </button>
            </div>
          </form>
        )}

        {/* Cases List */}
        {cases.length === 0 ? (
          <div className="text-center py-14 bg-slate-900/50 border border-dashed border-slate-800 rounded-2xl">
            <Shield className="w-9 h-9 text-slate-600 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-300">No seizure cases yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Click &quot;Initiate New Seizure Case&quot; to generate a collector pairing code.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {cases.map((c) => {
              const stats = getCaseStats(c);
              return (
                <div
                  key={c.id}
                  className={`p-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition ${
                    c.status === 'TAMPER_ALERT'
                      ? 'bg-red-950/25 border-red-500/40'
                      : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="space-y-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-mono text-xs font-bold text-emerald-400">
                        {c.case_code}
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${statusBadgeClasses(
                          c.status
                        )}`}
                      >
                        {c.status.replaceAll('_', ' ')}
                      </span>
                      {(c.status === 'OPEN' || c.status === 'SEIZING') && c.pairing_code && (
                        <span className="font-mono text-[11px] text-emerald-300 bg-slate-950 px-2 py-0.5 rounded-md border border-slate-800">
                          Code: {c.pairing_code}
                        </span>
                      )}
                    </div>

                    <h3 className="text-lg font-bold text-slate-100 truncate">{c.title}</h3>

                    <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <HardDrive className="w-3.5 h-3.5 text-slate-500" />
                        {stats.fileCount} files ({stats.totalMB} MB)
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                        Shamir Unlock: {stats.submittedShards}/2 shards
                      </span>
                    </div>
                  </div>

                  <Link
                    href={`/cases/${c.id}`}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 shrink-0 transition"
                  >
                    Open Case Vault
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
