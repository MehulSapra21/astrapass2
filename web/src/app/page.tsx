'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { startRegistration, startAuthentication } from '@simplewebauthn/browser';
import {
  Shield,
  Fingerprint,
  Scale,
  Cpu,
  BadgeCheck,
  Loader2,
  AudioWaveform,
  Upload,
  CheckCircle2,
} from 'lucide-react';
import IvrVerifyModal from '@/components/IvrVerifyModal';
import { parseVoiceCsv, type IvrModelSummary } from '@/lib/ivrVoiceVerify';

type Role = 'officer' | 'cyber' | 'court';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<Role>('officer');

  // Optional IVR dataset upload during registration
  const [enableIvrOnRegister, setEnableIvrOnRegister] = useState(false);
  const [ivrCsvText, setIvrCsvText] = useState<string | null>(null);
  const [ivrFileName, setIvrFileName] = useState<string | null>(null);
  const [ivrCsvSummary, setIvrCsvSummary] = useState<string | null>(null);

  // Phase 2 IVR gate during login
  const [pendingIvrLogin, setPendingIvrLogin] = useState(false);
  const [ivrModelInfo, setIvrModelInfo] = useState<IvrModelSummary | null>(null);
  const [ivrOpen, setIvrOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);

  function handleDatasetUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatus(null);

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || '');
        const frames = parseVoiceCsv(text);
        const voiced = frames.filter(
          (f) =>
            Number.isFinite(f.frequency_hz) &&
            f.frequency_hz >= 50 &&
            f.frequency_hz <= 500 &&
            (f.clarity === undefined || (f.clarity >= 0.5 && f.clarity <= 1.0))
        );

        if (voiced.length < 3) {
          setIvrCsvText(null);
          setIvrFileName(null);
          setIvrCsvSummary(null);
          setStatus({
            type: 'error',
            text: `Dataset needs at least 3 valid voiced frames (found ${voiced.length}).`,
          });
          return;
        }

        const freqs = voiced.map((f) => f.frequency_hz).sort((a, b) => a - b);
        const mid = Math.floor(freqs.length / 2);
        const med = freqs.length % 2 === 0 ? (freqs[mid - 1] + freqs[mid]) / 2 : freqs[mid];

        setIvrCsvText(text);
        setIvrFileName(file.name);
        setIvrCsvSummary(`${voiced.length} voiced frames · Median ${med.toFixed(2)} Hz`);
      } catch (err) {
        setIvrCsvText(null);
        setIvrFileName(null);
        setIvrCsvSummary(null);
        setStatus({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to parse voice dataset CSV.',
        });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setStatus(null);

    try {
      if (mode === 'register') {
        if (enableIvrOnRegister && !ivrCsvText) {
          throw new Error('Please upload your voice dataset CSV before enrolling.');
        }

        const optRes = await fetch('/api/auth/register/options', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, fullName, role }),
        });
        const options = await optRes.json();
        if (!optRes.ok) throw new Error(options.error || 'Failed to get registration options');

        const credential = await startRegistration({ optionsJSON: options });

        const verRes = await fetch('/api/auth/register/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username,
            credential,
            ivrEnabled: enableIvrOnRegister,
            ivrCsvText: enableIvrOnRegister ? ivrCsvText : null,
            ivrFileName: enableIvrOnRegister ? ivrFileName : null,
          }),
        });
        const verData = await verRes.json();
        if (!verRes.ok) throw new Error(verData.error || 'Passkey verification failed');

        setStatus({
          type: 'ok',
          text: verData.ivrLinked
            ? 'Passkey enrolled & IVR voice dataset linked! Redirecting...'
            : 'Hardware passkey enrolled! Redirecting...',
        });
        router.push('/dashboard');
      } else {
        const optRes = await fetch('/api/auth/login/options', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username }),
        });
        const options = await optRes.json();
        if (!optRes.ok) throw new Error(options.error || 'Failed to get login options');

        const credential = await startAuthentication({ optionsJSON: options });

        const verRes = await fetch('/api/auth/login/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, credential }),
        });
        const verData = await verRes.json();
        if (!verRes.ok) throw new Error(verData.error || 'Authentication failed');

        if (verData.requiresIvr) {
          setPendingIvrLogin(true);
          setIvrModelInfo(verData.ivrModelInfo || null);
          setStatus({
            type: 'ok',
            text: 'Phase 1 Passkey verified! Complete Phase 2 IVR Voice Check to continue.',
          });
          setIvrOpen(true);
          return;
        }

        setStatus({ type: 'ok', text: 'Verified via FIDO2 Passkey! Redirecting...' });
        router.push('/dashboard');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      setStatus({ type: 'error', text: msg });
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <Shield className="w-7 h-7 text-emerald-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">AstraPass Forensic Vault</h1>
            <p className="text-xs text-slate-400">Zero-Trust Digital Evidence Chain of Custody</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-xl mb-6 border border-slate-800">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setStatus(null);
            }}
            className={`py-2 text-sm font-medium rounded-lg transition ${
              mode === 'login' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Passkey Login
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setPendingIvrLogin(false);
              setStatus(null);
            }}
            className={`py-2 text-sm font-medium rounded-lg transition ${
              mode === 'register' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Enroll Authority
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
              Badge / Username
            </label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. officer_raj or judge_sharma"
              className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
            />
          </div>

          {mode === 'register' && (
            <>
              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Inspector Raj Verma"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div>
                <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                  Chain-of-Custody Role
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'officer', label: 'Officer', icon: BadgeCheck },
                    { id: 'cyber', label: 'Cyber Lab', icon: Cpu },
                    { id: 'court', label: 'Court', icon: Scale },
                  ].map((item) => {
                    const Icon = item.icon;
                    const active = role === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setRole(item.id as Role)}
                        className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border text-xs font-medium transition ${
                          active
                            ? 'bg-emerald-500/15 border-emerald-500 text-emerald-300'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional IVR Dataset Linking */}
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <AudioWaveform className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div>
                      <p className="text-xs font-semibold text-slate-200">
                        Add IVR Voice Verification (Optional)
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Require Phase-2 voice match on login using your CSV dataset
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={enableIvrOnRegister}
                    onChange={(e) => {
                      setEnableIvrOnRegister(e.target.checked);
                      if (!e.target.checked) {
                        setIvrCsvText(null);
                        setIvrFileName(null);
                        setIvrCsvSummary(null);
                      }
                    }}
                    className="h-4 w-4 accent-emerald-500 rounded"
                  />
                </label>

                {enableIvrOnRegister && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-2">
                    <label className="flex items-center justify-center gap-2 w-full py-2.5 px-3 rounded-lg border border-dashed border-slate-700 hover:border-emerald-500/60 bg-slate-900/60 text-xs font-medium text-slate-300 cursor-pointer transition">
                      <Upload className="w-3.5 h-3.5 text-emerald-400" />
                      {ivrFileName ? `Change Dataset (${ivrFileName})` : 'Upload Voice Dataset (.csv)'}
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        onChange={handleDatasetUpload}
                        className="hidden"
                      />
                    </label>
                    {ivrCsvSummary && (
                      <p className="text-[11px] text-emerald-400 flex items-center gap-1.5 font-mono">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        {ivrCsvSummary}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {status && (
            <div
              className={`p-3 rounded-lg text-xs border ${
                status.type === 'error'
                  ? 'bg-red-500/10 border-red-500/30 text-red-300'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              }`}
            >
              {status.text}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 font-semibold text-sm flex items-center justify-center gap-2 transition"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Fingerprint className="w-4 h-4" />
            )}
            {mode === 'register' ? 'Enroll FIDO2 Passkey' : 'Authenticate with Passkey'}
          </button>

          {mode === 'login' && pendingIvrLogin && (
            <button
              type="button"
              onClick={() => setIvrOpen(true)}
              className="w-full py-2.5 rounded-xl border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 font-semibold text-sm flex items-center justify-center gap-2 transition"
            >
              <AudioWaveform className="w-4 h-4" />
              Continue Phase 2: IVR Voice Check
            </button>
          )}
        </form>
      </div>

      <IvrVerifyModal
        open={ivrOpen}
        onClose={() => setIvrOpen(false)}
        loginGate={true}
        modelInfo={ivrModelInfo}
        onVerified={(res) => {
          if (res.verified && res.sessionGranted) {
            setStatus({
              type: 'ok',
              text: `IVR Passed (${res.confidenceScore}% match · ${res.medianFreqHz} Hz)! Entering Vault...`,
            });
            setTimeout(() => {
              setIvrOpen(false);
              router.push('/dashboard');
            }, 900);
          } else if (!res.verified) {
            setStatus({
              type: 'error',
              text: `IVR Denied — Voice mismatch (${res.medianFreqHz} Hz). Retry to complete login.`,
            });
          }
        }}
      />
    </main>
  );
}
