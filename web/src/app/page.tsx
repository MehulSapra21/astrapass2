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
  Mic,
  CheckCircle2,
} from 'lucide-react';
import IvrVerifyModal from '@/components/IvrVerifyModal';
import {
  extractPitchHz,
  extractVocalTractFeatures,
  getMedian,
  type BiometricProfile,
} from '@/lib/cybercupVoice';

type Role = 'officer' | 'cyber' | 'court';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<Role>('officer');

  // Optional CyberCup 3.5s voiceprint enrollment during registration
  const [enableIvrOnRegister, setEnableIvrOnRegister] = useState(false);
  const [enrolledVoiceprint, setEnrolledVoiceprint] = useState<BiometricProfile | null>(null);
  const [recordingBaseline, setRecordingBaseline] = useState(false);

  // Phase 2 IVR login state
  const [pendingIvrLogin, setPendingIvrLogin] = useState(false);
  const [challengePhrase, setChallengePhrase] = useState('SOLAR RIVER');
  const [enrolledSummary, setEnrolledSummary] = useState<{ f0: number; centroid: number } | null>(
    null
  );
  const [ivrOpen, setIvrOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);

  // Exact CyberCup 3.5-second baseline voiceprint capture
  async function recordBaselineVoiceprint() {
    const win = window as unknown as { webkitAudioContext?: typeof AudioContext };
    try {
      setRecordingBaseline(true);
      setEnrolledVoiceprint(null);
      setStatus({
        type: 'ok',
        text: 'Speak continuously and clearly for 3.5 seconds (e.g., "Solar River, Shadow Valley")...',
      });

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const AudioCtx = window.AudioContext || win.webkitAudioContext!;
      const audioContext = new AudioCtx();
      const source = audioContext.createMediaStreamSource(stream);

      const highPass = audioContext.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = 80;

      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 4096;
      source.connect(highPass);
      highPass.connect(analyser);

      const timeData = new Float32Array(analyser.fftSize);
      const freqData = new Float32Array(analyser.frequencyBinCount);

      const pitchSamples: number[] = [];
      const centroidSamples: number[] = [];
      const diffsAccumulator = new Float32Array(15);
      let voicedFrames = 0;

      const interval = setInterval(() => {
        analyser.getFloatTimeDomainData(timeData);
        const pitchHz = extractPitchHz(timeData, audioContext.sampleRate);

        if (pitchHz !== null) {
          analyser.getFloatFrequencyData(freqData);
          const { centroid, diffs } = extractVocalTractFeatures(
            freqData,
            audioContext.sampleRate,
            analyser.fftSize
          );

          pitchSamples.push(pitchHz);
          centroidSamples.push(centroid);
          for (let i = 0; i < 15; i++) diffsAccumulator[i] += diffs[i];
          voicedFrames++;
        }
      }, 40);

      setTimeout(() => {
        clearInterval(interval);
        stream.getTracks().forEach((t) => t.stop());
        audioContext.close().catch(() => {});

        if (voicedFrames < 6) {
          setStatus({
            type: 'error',
            text: 'Voice too quiet or brief. Please speak louder and continuously.',
          });
          setRecordingBaseline(false);
          return;
        }

        const profile: BiometricProfile = {
          f0: getMedian(pitchSamples),
          centroid: getMedian(centroidSamples),
          formantDiffs: Array.from(diffsAccumulator).map((v) => v / voicedFrames),
        };

        setEnrolledVoiceprint(profile);
        setStatus({
          type: 'ok',
          text: `Biometrics Locked! Fundamental Pitch: ${profile.f0.toFixed(1)} Hz | Resonance: ${profile.centroid.toFixed(0)} Hz`,
        });
        setRecordingBaseline(false);
      }, 3500);
    } catch {
      setStatus({ type: 'error', text: 'Microphone permission denied.' });
      setRecordingBaseline(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setStatus(null);

    try {
      if (mode === 'register') {
        if (enableIvrOnRegister && !enrolledVoiceprint) {
          throw new Error('Please record your 3.5-second voiceprint first.');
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
            voiceprint: enableIvrOnRegister ? enrolledVoiceprint : null,
          }),
        });
        const verData = await verRes.json();
        if (!verRes.ok) throw new Error(verData.error || 'Passkey verification failed');

        setStatus({
          type: 'ok',
          text: verData.ivrLinked
            ? 'Passkey & Voiceprint secured! Redirecting...'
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
          setEnrolledSummary(verData.enrolledSummary || null);
          setStatus({
            type: 'ok',
            text: `Phase 1 Passkey verified! Complete Phase 2 IVR ("${verData.challengePhrase || 'SOLAR RIVER'}").`,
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

              {/* Optional CyberCup 3.5s Voiceprint Enrollment */}
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <AudioWaveform className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div>
                      <p className="text-xs font-semibold text-slate-200">
                        Add IVR Acoustic Voice Login (Optional)
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Record 3.5s voiceprint for Phase-2 spoken verification
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={enableIvrOnRegister}
                    onChange={(e) => {
                      setEnableIvrOnRegister(e.target.checked);
                      if (!e.target.checked) setEnrolledVoiceprint(null);
                    }}
                    className="h-4 w-4 accent-emerald-500 rounded"
                  />
                </label>

                {enableIvrOnRegister && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-2">
                    <button
                      type="button"
                      disabled={recordingBaseline}
                      onClick={recordBaselineVoiceprint}
                      className={`flex items-center justify-center gap-2 w-full py-2.5 px-3 rounded-lg border text-xs font-semibold transition ${
                        recordingBaseline
                          ? 'bg-red-600/20 border-red-500 text-red-300 animate-pulse'
                          : enrolledVoiceprint
                          ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                          : 'bg-slate-900/60 border-slate-700 hover:border-emerald-500/60 text-slate-200'
                      }`}
                    >
                      <Mic className="w-3.5 h-3.5" />
                      {recordingBaseline
                        ? 'Recording (3.5s)... Speak continuously now'
                        : enrolledVoiceprint
                        ? 'Voiceprint Locked · Click to Re-record'
                        : 'Record 3.5s Baseline Voiceprint'}
                    </button>

                    {enrolledVoiceprint && (
                      <p className="text-[11px] text-emerald-400 flex items-center gap-1.5 font-mono">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        f0: {enrolledVoiceprint.f0.toFixed(1)} Hz · Centroid:{' '}
                        {enrolledVoiceprint.centroid.toFixed(0)} Hz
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
            disabled={loading || recordingBaseline}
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
        enrolledSummary={enrolledSummary}
        onVerified={(res) => {
          if (res.verified && res.sessionGranted) {
            setStatus({
              type: 'ok',
              text: res.message || `Verified (${res.passedCount}/12)! Entering Vault...`,
            });
            setTimeout(() => {
              setIvrOpen(false);
              router.push('/dashboard');
            }, 1200);
          } else if (!res.verified && res.error) {
            setStatus({ type: 'error', text: res.error });
          }
        }}
      />
    </main>
  );
}
