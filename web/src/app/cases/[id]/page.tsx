'use client';

import { useEffect, useState, useCallback, Suspense } from 'react';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Lock,
  Unlock,
  Download,
  RefreshCw,
  Bug,
  FileText,
  Clock,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ScanFace,
} from 'lucide-react';
import type { WatchlistMatch } from '@/lib/watchlist';

interface SessionUser {
  id: string;
  username: string;
  full_name: string;
  role: 'officer' | 'cyber' | 'court';
}

interface CaseData {
  id: string;
  case_code: string;
  pairing_code: string;
  title: string;
  description: string;
  status: string;
  master_key_hash: string;
}

interface EvidenceFile {
  id: string;
  original_path: string;
  file_name: string;
  file_size: number;
  sha256_plaintext: string;
  sha256_ciphertext: string;
  tamper_verified: boolean;
  flagged_reason: string;
  ai_summary?: string | null;
  evidence_flag?: 'EVIDENCE' | 'NOT_EVIDENCE' | null;
  watchlist_matches?: WatchlistMatch[] | null;
  uploaded_at: string;
}

interface ShardStatus {
  id: string;
  role: 'officer' | 'cyber' | 'court';
  submitted_for_unlock: boolean;
  submitted_at: string | null;
}

interface CustodyLog {
  id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  details: Record<string, unknown>;
  prev_log_hash: string;
  log_hash: string;
  created_at: string;
}

function hasWatchlistMatch(f: EvidenceFile): boolean {
  return Array.isArray(f.watchlist_matches) && f.watchlist_matches.length > 0;
}

function CaseDetailContent() {
  const params = useParams();
  const id = String(params.id);
  const router = useRouter();

  const [user, setUser] = useState<SessionUser | null>(null);
  const [caseRow, setCaseRow] = useState<CaseData | null>(null);
  const [files, setFiles] = useState<EvidenceFile[]>([]);
  const [shards, setShards] = useState<ShardStatus[]>([]);
  const [logs, setLogs] = useState<CustodyLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState<'all' | 'evidence'>('all');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadDetail = useCallback(async () => {
    const res = await fetch(`/api/cases/${id}`);
    if (res.ok) {
      const data = await res.json();
      setCaseRow(data.case);
      setFiles(data.files);
      setShards(data.shards);
      setLogs(data.logs);
    }
  }, [id]);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data?.authenticated) {
          router.replace('/');
        } else {
          setUser(data.user);
          loadDetail().finally(() => setLoading(false));
        }
      });
  }, [router, loadDetail]);

  useEffect(() => {
    if (!user) return;
    const t = setInterval(loadDetail, 4000);
    return () => clearInterval(t);
  }, [user, loadDetail]);

  async function handleSubmitShard() {
    setBusyAction('shard');
    setBanner(null);
    try {
      const res = await fetch(`/api/cases/${id}/submit-shard`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setBanner({
        type: 'ok',
        text: data.unlocked
          ? '2-of-3 Shamir Quorum reached! AES-256 key reconstructed. Evidence unlocked for Court.'
          : 'Your cryptographic shard has been authorized. Waiting for 1 more authority role.',
      });
      await loadDetail();
    } catch (e: unknown) {
      setBanner({ type: 'err', text: e instanceof Error ? e.message : 'Shard submission failed' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyIntegrity() {
    setBusyAction('verify');
    setBanner(null);
    try {
      const res = await fetch(`/api/cases/${id}/verify`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setBanner({
        type: data.intact ? 'ok' : 'err',
        text: data.intact
          ? `Integrity Audit PASSED: All ${data.totalChecked} encrypted files match their SHA-256 fingerprints.`
          : `TAMPER ALERT! ${data.tamperedCount} file(s) failed SHA-256 verification: ${data.tamperedFiles.join(', ')}`,
      });
      await loadDetail();
    } catch (e: unknown) {
      setBanner({ type: 'err', text: e instanceof Error ? e.message : 'Audit failed' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSimulateTamper() {
    setBusyAction('tamper');
    setBanner(null);
    try {
      const res = await fetch(`/api/cases/${id}/simulate-tamper`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setBanner({ type: 'err', text: data.message });
      await loadDetail();
    } catch (e: unknown) {
      setBanner({ type: 'err', text: e instanceof Error ? e.message : 'Simulation failed' });
    } finally {
      setBusyAction(null);
    }
  }

  if (loading || !user || !caseRow) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
      </main>
    );
  }

  const submittedCount = shards.filter((s) => s.submitted_for_unlock).length;
  const isUnlocked = submittedCount >= 2;
  const myShard = shards.find((s) => s.role === user.role);
  const totalMB = (
    files.reduce((acc, f) => acc + Number(f.file_size), 0) /
    (1024 * 1024)
  ).toFixed(2);

  const flaggedEvidenceCount = files.filter(
    (f) => f.evidence_flag === 'EVIDENCE' || hasWatchlistMatch(f)
  ).length;
  const visibleFiles =
    fileFilter === 'evidence'
      ? files.filter((f) => f.evidence_flag === 'EVIDENCE' || hasWatchlistMatch(f))
      : files;

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 pb-16">
      <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-2 text-xs text-slate-400 hover:text-slate-200"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Vault Dashboard
        </Link>

        {/* Case Header */}
        <div
          className={`p-6 rounded-2xl border ${
            caseRow.status === 'TAMPER_ALERT'
              ? 'bg-red-950/30 border-red-500/50'
              : 'bg-slate-900 border-slate-800'
          }`}
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-3 mb-1">
                <span className="font-mono text-sm text-emerald-400 font-bold">
                  {caseRow.case_code}
                </span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 font-semibold">
                  {caseRow.status.replaceAll('_', ' ')}
                </span>
              </div>
              <h1 className="text-2xl font-bold">{caseRow.title}</h1>
              {caseRow.description && (
                <p className="text-sm text-slate-400 mt-1">{caseRow.description}</p>
              )}
              <p className="text-xs font-mono text-slate-500 mt-2">
                Master Key SHA-256: {caseRow.master_key_hash.slice(0, 32)}...
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={handleVerifyIntegrity}
                disabled={busyAction !== null || files.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold transition"
              >
                <RefreshCw className={`w-4 h-4 ${busyAction === 'verify' ? 'animate-spin' : ''}`} />
                Run Integrity Audit
              </button>
              <button
                onClick={handleSimulateTamper}
                disabled={busyAction !== null || files.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 disabled:opacity-40 text-xs font-semibold transition"
                title="Flips 1 byte in Supabase Storage to prove tamper detection works"
              >
                <Bug className="w-4 h-4" />
                Simulate 1-Byte Tamper
              </button>
            </div>
          </div>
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

        {/* Shamir 2-of-3 Quorum Section */}
        <section className="p-6 rounded-2xl bg-slate-900 border border-slate-800">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
            <div className="flex items-center gap-3">
              {isUnlocked ? (
                <Unlock className="w-5 h-5 text-emerald-400" />
              ) : (
                <Lock className="w-5 h-5 text-amber-400" />
              )}
              <div>
                <h2 className="font-bold text-base">
                  Shamir&apos;s Secret Sharing — 2-of-3 Cryptographic Quorum ({submittedCount}/2)
                </h2>
                <p className="text-xs text-slate-400">
                  Requires any 2 distinct authorities (Officer, Cyber Lab, Court) to reconstruct the AES-256 key.
                </p>
              </div>
            </div>

            {myShard && !myShard.submitted_for_unlock && (
              <button
                onClick={handleSubmitShard}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition"
              >
                <KeyRound className="w-4 h-4" />
                Authorize {user.role.toUpperCase()} Shard
              </button>
            )}
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            {(['officer', 'cyber', 'court'] as const).map((r) => {
              const s = shards.find((x) => x.role === r);
              const done = Boolean(s?.submitted_for_unlock);
              return (
                <div
                  key={r}
                  className={`p-4 rounded-xl border ${
                    done
                      ? 'bg-emerald-500/10 border-emerald-500/40'
                      : 'bg-slate-950 border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs uppercase font-bold tracking-wider">{r} Shard</span>
                    {done ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Lock className="w-4 h-4 text-slate-600" />
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    {done ? 'Authorized & Verified' : 'Awaiting FIDO2 authority'}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Evidence Files Table */}
        <section className="p-6 rounded-2xl bg-slate-900 border border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="font-bold text-base flex items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-400" />
              Seized Evidence Files ({files.length} files · {totalMB} MB)
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              {files.length > 0 && (
                <div className="inline-flex p-0.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setFileFilter('all')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      fileFilter === 'all'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    All ({files.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFileFilter('evidence')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      fileFilter === 'evidence'
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Flagged Evidence ({flaggedEvidenceCount})
                  </button>
                </div>
              )}

              {(caseRow.status === 'OPEN' || caseRow.status === 'SEIZING') && (
                <span className="text-xs font-mono text-emerald-300 bg-slate-950 px-3 py-1 rounded-lg border border-slate-800">
                  Pairing Code: {caseRow.pairing_code}
                </span>
              )}
            </div>
          </div>

          {visibleFiles.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              {files.length === 0
                ? 'Waiting for Forensic Collector `.exe` to upload encrypted evidence...'
                : 'No documents flagged as evidence yet.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-400 uppercase">
                  <tr>
                    <th className="py-2.5 pr-4">File & Document Triage</th>
                    <th className="py-2.5 pr-4">Size</th>
                    <th className="py-2.5 pr-4">SHA-256</th>
                    <th className="py-2.5 pr-4">Integrity</th>
                    <th className="py-2.5 text-right">Court Access</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {visibleFiles.map((f) => (
                    <tr key={f.id} className="hover:bg-slate-800/30 align-top">
                      <td className="py-3 pr-4 max-w-md">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-slate-200">{f.file_name}</p>
                          {f.evidence_flag === 'EVIDENCE' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-bold uppercase tracking-wide">
                              <AlertTriangle className="w-3 h-3" />
                              Usable as Evidence
                            </span>
                          )}
                          {f.evidence_flag === 'NOT_EVIDENCE' && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-400 text-[10px] font-semibold uppercase tracking-wide">
                              Not Evidence
                            </span>
                          )}
                          {hasWatchlistMatch(f) && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-500/20 border border-red-500/50 text-red-300 text-[10px] font-bold uppercase tracking-wide">
                              <ScanFace className="w-3 h-3" />
                              Watchlist Match ({f.watchlist_matches!.length})
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 font-mono truncate max-w-xs mt-0.5">
                          {f.original_path}
                        </p>
                        {f.ai_summary && (
                          <p
                            className={`text-xs mt-1.5 leading-snug ${
                              f.ai_summary.includes('(AI skipped:')
                                ? 'text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-2 py-1'
                                : 'text-slate-300'
                            }`}
                          >
                            {f.ai_summary}
                          </p>
                        )}
                        {hasWatchlistMatch(f) && (
                          <div className="mt-2 space-y-2">
                            {f.watchlist_matches!.map((m) => (
                              <div
                                key={m.personId}
                                className="flex items-start gap-2.5 p-2 rounded-xl bg-red-950/35 border border-red-500/40"
                              >
                                <img
                                  src={m.photoUrl || `/api/watchlist/${m.personId}/photo`}
                                  alt={m.fullName}
                                  className="w-12 h-12 rounded-lg object-cover border border-red-500/40 shrink-0 bg-slate-950"
                                />
                                <div className="min-w-0 text-[11px] leading-snug space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-bold text-red-200">{m.fullName}</span>
                                    {m.alias && (
                                      <span className="text-red-300/80">({m.alias})</span>
                                    )}
                                    <span className="px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/40 text-red-200 text-[9px] font-bold uppercase">
                                      {m.category}
                                    </span>
                                    <span className="font-mono text-emerald-300 text-[10px]">
                                      {m.confidence}% match
                                    </span>
                                  </div>
                                  {m.idNumber && (
                                    <p className="text-slate-300 font-mono">ID: {m.idNumber}</p>
                                  )}
                                  {(m.phone || m.address) && (
                                    <p className="text-slate-300">
                                      {[m.phone, m.address].filter(Boolean).join(' · ')}
                                    </p>
                                  )}
                                  {m.notes && <p className="text-slate-400">{m.notes}</p>}
                                  <p className="text-red-300/90 italic">{m.reason}</p>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-slate-300 whitespace-nowrap">
                        {(Number(f.file_size) / 1024).toFixed(1)} KB
                      </td>
                      <td className="py-3 pr-4 font-mono text-slate-400 whitespace-nowrap">
                        {f.sha256_plaintext.slice(0, 16)}...
                      </td>
                      <td className="py-3 pr-4 whitespace-nowrap">
                        {f.tamper_verified ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                            <ShieldCheck className="w-3.5 h-3.5" /> Verified
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-400 font-bold">
                            <ShieldAlert className="w-3.5 h-3.5" /> TAMPERED
                          </span>
                        )}
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        {isUnlocked ? (
                          <a
                            href={`/api/cases/${caseRow.id}/files/${f.id}/download`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold transition"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Decrypt
                          </a>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Lock className="w-3.5 h-3.5" /> Locked (2/3)
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Immutable Hash-Chained Custody Ledger */}
        <section className="p-6 rounded-2xl bg-slate-900 border border-slate-800">
          <h2 className="font-bold text-base flex items-center gap-2 mb-4">
            <Clock className="w-4 h-4 text-emerald-400" />
            Immutable Hash-Chained Custody Ledger
          </h2>
          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {logs.map((log) => (
              <div
                key={log.id}
                className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-emerald-300">{log.action}</span>
                  <span className="text-slate-500">
                    {new Date(log.created_at).toLocaleString()}
                  </span>
                </div>
                <p className="text-slate-300 mt-1">
                  Actor: <span className="font-semibold">{log.actor_name}</span> ({log.actor_role})
                </p>
                <p className="font-mono text-[10px] text-slate-500 mt-1 break-all">
                  Prev: {log.prev_log_hash.slice(0, 16)}... → Block: {log.log_hash.slice(0, 24)}...
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

export default function CaseDetailPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
        </main>
      }
    >
      <CaseDetailContent />
    </Suspense>
  );
}
