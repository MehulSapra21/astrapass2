'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { startRegistration, startAuthentication } from '@simplewebauthn/browser';
import { Shield, Fingerprint, Scale, Cpu, BadgeCheck, Loader2 } from 'lucide-react';

type Role = 'officer' | 'cyber' | 'court';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<Role>('officer');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setStatus(null);

    try {
      if (mode === 'register') {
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
          body: JSON.stringify({ username, credential }),
        });
        const verData = await verRes.json();
        if (!verRes.ok) throw new Error(verData.error || 'Passkey verification failed');

        setStatus({ type: 'ok', text: 'Hardware passkey enrolled! Redirecting...' });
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
            <p className="text-xs text-slate-400">Zero-Trust Crime-Scene-to-Court Evidence Custody</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-xl mb-6 border border-slate-800">
          <button
            type="button"
            onClick={() => { setMode('login'); setStatus(null); }}
            className={`py-2 text-sm font-medium rounded-lg transition ${
              mode === 'login' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Passkey Login
          </button>
          <button
            type="button"
            onClick={() => { setMode('register'); setStatus(null); }}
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
        </form>
      </div>
    </main>
  );
}
