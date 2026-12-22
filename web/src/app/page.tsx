'use client';

import { useState, useRef } from 'react';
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
  Mic,
} from 'lucide-react';
import IvrVerifyModal from '@/components/IvrVerifyModal';
import {
  aggregateAcousticSignature,
  detectPitchAndClarity,
  extractAcousticFrame,
  summarizeVoiceCsv,
  type AcousticFrameFeatures,
  type AcousticSignature,
  type IvrModelSummary,
} from '@/lib/ivrVoiceVerify';

type Role = 'officer' | 'cyber' | 'court';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<Role>('officer');

  // Optional IVR dataset + mandatory 4s voiceprint enrollment on both phrases
  const [enableIvrOnRegister, setEnableIvrOnRegister] = useState(false);
  const [ivrCsvText, setIvrCsvText] = useState<string | null>(null);
  const [ivrFileName, setIvrFileName] = useState<string | null>(null);
  const [ivrCsvSummary, setIvrCsvSummary] = useState<string | null>(null);
  const [ivrAcousticProfile, setIvrAcousticProfile] = useState<AcousticSignature | null>(null);
  const [recordingTimbre, setRecordingTimbre] = useState(false);
  const [timbreProgress, setTimbreProgress] = useState(0);
  const timbreRafRef = useRef<number | null>(null);

  // Phase 2 IVR gate during login
  const [pendingIvrLogin, setPendingIvrLogin] = useState(false);
  const [challengePhrase, setChallengePhrase] = useState('SOLAR RIVER');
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
        const summary = summarizeVoiceCsv(text);

        setIvrCsvText(text);
        setIvrFileName(file.name);
        setIvrCsvSummary(
          `${summary.voicedFrames} clean frames · Median ${summary.medianHz.toFixed(1)} Hz · Band ${summary.acceptedBandHz[0]}–${summary.acceptedBandHz[1]} Hz`
        );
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

  async function handleRecordTimbreEnrollment() {
    setStatus(null);
    setIvrAcousticProfile(null);
    setTimbreProgress(0);

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus({ type: 'error', text: 'Microphone API unavailable in this browser.' });
      return;
    }

    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
      audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);

      const hpFilter = audioCtx.createBiquadFilter();
      hpFilter.type = 'highpass';
      hpFilter.frequency.value = 80;

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 4096;

      source.connect(hpFilter);
      hpFilter.connect(analyser);

      const timeBuf = new Float32Array(analyser.fftSize);
      const freqDbBuf = new Float32Array(analyser.frequencyBinCount);
      const collected: AcousticFrameFeatures[] = [];
      const durationMs = 4000;
      const startTime = Date.now();
      let lastSampleTime = 0;

      setRecordingTimbre(true);

      await new Promise<void>((resolve) => {
        const tick = () => {
          const now = Date.now();
          const elapsed = now - startTime;
          setTimbreProgress(Math.min(100, (elapsed / durationMs) * 100));

          if (now - lastSampleTime >= 50) {
            lastSampleTime = now;
            analyser.getFloatTimeDomainData(timeBuf);
            const pitch = detectPitchAndClarity(
              timeBuf.subarray(0, 2048),
              audioCtx!.sampleRate
            );
            if (pitch && pitch.clarity >= 0.7) {
              analyser.getFloatFrequencyData(freqDbBuf);
              const frame = extractAcousticFrame(
                freqDbBuf,
                audioCtx!.sampleRate,
                analyser.fftSize
              );
              if (frame) collected.push(frame);
            }
          }

          if (elapsed < durationMs) {
            timbreRafRef.current = requestAnimationFrame(tick);
          } else {
            resolve();
          }
        };
        timbreRafRef.current = requestAnimationFrame(tick);
      });

      const sig = aggregateAcousticSignature(collected);
      if (!sig) {
        throw new Error(
          'Not enough clear voice detected. Say "Solar River, Shadow Valley" clearly.'
        );
      }

      setIvrAcousticProfile(sig);
      setStatus({
        type: 'ok',
        text: `Voiceprint enrolled (${sig.frameCount} frames · Centroid ${sig.spectralCentroidHz.toFixed(0)} Hz).`,
      });
    } catch (err) {
      setStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not capture voice timbre.',
      });
    } finally {
      if (timbreRafRef.current !== null) cancelAnimationFrame(timbreRafRef.current);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (audioCtx) audioCtx.close().catch(() => {});
      setRecordingTimbre(false);
      setTimbreProgress(0);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setStatus(null);

    try {
      if (mode === 'register') {
        if (enableIvrOnRegister && !ivrCsvText) {
          throw new Error('Please upload your pitch dataset CSV before enrolling.');
        }
        if (enableIvrOnRegister && !ivrAcousticProfile) {
          throw new Error(
            'Please record your voiceprint ("Solar River, Shadow Valley") before enrolling.'
          );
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
            ivrAcousticProfile: enableIvrOnRegister ? ivrAcousticProfile : null,
          }),
        });
        const verData = await verRes.json();
        if (!verRes.ok) throw new Error(verData.error || 'Passkey verification failed');

        setStatus({
          type: 'ok',
          text: verData.timbreEnrolled
            ? 'Passkey + Phrase Voiceprint linked! Redirecting...'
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
          setChallengePhrase(verData.challengePhrase || 'SOLAR RIVER');
          setIvrModelInfo(verData.ivrModelInfo || null);
          setStatus({
            type: 'ok',
            text: `Phase 1 Passkey verified! Speak "${verData.challengePhrase || 'SOLAR RIVER'}" to complete login.`,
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
              placeholder="e.g. officer_mehul or judge_sharma"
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
                  placeholder="Inspector Mehul Sapra"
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

              {/* Optional IVR Dataset + 4s Phrase Voiceprint Enrollment */}
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <AudioWaveform className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div>
                      <p className="text-xs font-semibold text-slate-200">
                        Add 12-Factor IVR Voice Login (Optional)
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Pitch CSV + spoken voiceprint (&quot;Solar River, Shadow Valley&quot;)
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
                        setIvrAcousticProfile(null);
                      }
                    }}
                    className="h-4 w-4 accent-emerald-500 rounded"
                  />
                </label>

                {enableIvrOnRegister && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
                    <label className="flex items-center justify-center gap-2 w-full py-2.5 px-3 rounded-lg border border-dashed border-slate-700 hover:border-emerald-500/60 bg-slate-900/60 text-xs font-medium text-slate-300 cursor-pointer transition">
                      <Upload className="w-3.5 h-3.5 text-emerald-400" />
                      {ivrFileName ? `1. Dataset: ${ivrFileName}` : '1. Upload Pitch Dataset (.csv)'}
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

                    <div className="space-y-1.5">
                      <button
                        type="button"
                        disabled={recordingTimbre}
                        onClick={handleRecordTimbreEnrollment}
                        className={`flex items-center justify-center gap-2 w-full py-2.5 px-3 rounded-lg border text-xs font-semibold transition ${
                          recordingTimbre
                            ? 'bg-red-600/20 border-red-500 text-red-300 animate-pulse'
                            : ivrAcousticProfile
                            ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                            : 'bg-slate-900/60 border-slate-700 hover:border-emerald-500/60 text-slate-200'
                        }`}
                      >
                        <Mic className="w-3.5 h-3.5" />
                        {recordingTimbre
                          ? 'Recording (4s)... Say "Solar River, Shadow Valley"'
                          : ivrAcousticProfile
                          ? `2. Voiceprint Captured (${ivrAcousticProfile.frameCount} frames) · Re-record`
                          : '2. Record Voiceprint: "Solar River, Shadow Valley"'}
                      </button>

                      {recordingTimbre && (
                        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 transition-all duration-75"
                            style={{ width: `${timbreProgress}%` }}
                          />
                        </div>
                      )}
                    </div>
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
            disabled={loading || recordingTimbre}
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
              Continue Phase 2: Speak &quot;{challengePhrase}&quot;
            </button>
          )}
        </form>
      </div>

      <IvrVerifyModal
        open={ivrOpen}
        onClose={() => setIvrOpen(false)}
        loginGate={true}
        challengePhrase={challengePhrase}
        modelInfo={ivrModelInfo}
        onVerified={(res) => {
          if (res.verified && res.sessionGranted) {
            setStatus({
              type: 'ok',
              text: `Phrase & Voiceprint Verified (${res.passedFactors}/${res.totalFactors} factors)! Entering Vault...`,
            });
            setTimeout(() => {
              setIvrOpen(false);
              router.push('/dashboard');
            }, 900);
          } else if (!res.verified) {
            setStatus({
              type: 'error',
              text: res.reason,
            });
          }
        }}
      />
    </main>
  );
}
