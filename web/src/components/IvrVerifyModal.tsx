'use client';

import { useState, useRef, useEffect } from 'react';
import {
  Mic,
  MicOff,
  Upload,
  X,
  ShieldCheck,
  ShieldAlert,
  Activity,
  CheckCircle2,
  XCircle,
  Loader2,
  AudioWaveform,
  SlidersHorizontal,
} from 'lucide-react';
import {
  detectPitchAndClarity,
  getModelSummary,
  parseVoiceCsv,
  VOICE_MODEL,
  type IvrModelSummary,
  type IvrVerificationMode,
  type IvrVerificationResult,
  type VoiceFrameInput,
} from '@/lib/ivrVoiceVerify';

interface IvrVerifyModalProps {
  open: boolean;
  onClose: () => void;
  caseId?: string;
  loginGate?: boolean;
  modelInfo?: IvrModelSummary | null;
  onVerified?: (result: IvrVerificationResult) => void;
}

const DEFAULT_MODEL_INFO = getModelSummary(VOICE_MODEL);
const GAUGE_MIN = 70;
const GAUGE_MAX = 220;

function hzToGaugePct(hz: number): number {
  return Math.max(0, Math.min(100, ((hz - GAUGE_MIN) / (GAUGE_MAX - GAUGE_MIN)) * 100));
}

export default function IvrVerifyModal({
  open,
  onClose,
  caseId,
  loginGate = false,
  modelInfo,
  onVerified,
}: IvrVerifyModalProps) {
  const activeModel = modelInfo || DEFAULT_MODEL_INFO;
  const refMinHz = activeModel.acceptedBandHz[0];
  const refMaxHz = activeModel.acceptedBandHz[1];
  const refMedianHz = activeModel.referenceMedianHz;
  const cvMetrics = activeModel.cvMetrics;

  const [tab, setTab] = useState<IvrVerificationMode>('live');
  const [recording, setRecording] = useState(false);
  const [progress, setProgress] = useState(0);
  const [liveHz, setLiveHz] = useState<number | null>(null);
  const [liveClarity, setLiveClarity] = useState<number | null>(null);
  const [capturedCount, setCapturedCount] = useState(0);
  const [manualInput, setManualInput] = useState('112.4, 114.2, 110.8, 115.1, 111.6');
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IvrVerificationResult | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const capturedRef = useRef<VoiceFrameInput[]>([]);

  function releaseMicResources() {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }

  function stopMic() {
    releaseMicResources();
    setRecording(false);
  }

  useEffect(() => {
    if (!open) {
      releaseMicResources();
    }
    return () => releaseMicResources();
  }, [open]);

  if (!open) return null;

  async function submitVerification(frames: VoiceFrameInput[], mode: IvrVerificationMode) {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/ivr/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ frames, mode, caseId, loginGate }),
      });
      const data = await res.json();
      if (data?.verdict) {
        const typed = data as IvrVerificationResult;
        setResult(typed);
        if (onVerified) onVerified(typed);
      } else {
        setError(data?.error || 'IVR verification failed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error during IVR verification.');
    } finally {
      setBusy(false);
    }
  }

  async function startLiveCapture() {
    setError(null);
    setResult(null);
    setProgress(0);
    setCapturedCount(0);
    setLiveHz(null);
    setLiveClarity(null);
    capturedRef.current = [];

    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Microphone API is unavailable in this browser. Use the CSV Upload or Manual Hz tab.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
      streamRef.current = stream;

      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      const buffer = new Float32Array(analyser.fftSize);
      const durationMs = 3000;
      const startTime = Date.now();
      let lastSampleTime = 0;
      setRecording(true);

      const tick = () => {
        const now = Date.now();
        const elapsed = now - startTime;
        setProgress(Math.min(100, (elapsed / durationMs) * 100));

        if (now - lastSampleTime >= 40) {
          lastSampleTime = now;
          analyser.getFloatTimeDomainData(buffer);
          const pitch = detectPitchAndClarity(buffer, audioCtx.sampleRate);
          if (pitch) {
            setLiveHz(Number(pitch.frequency_hz.toFixed(1)));
            setLiveClarity(Number(pitch.clarity.toFixed(3)));
            if (pitch.clarity >= 0.72) {
              capturedRef.current.push({
                frequency_hz: pitch.frequency_hz,
                clarity: pitch.clarity,
                time_s: elapsed / 1000,
              });
              setCapturedCount(capturedRef.current.length);
            }
          }
        }

        if (elapsed < durationMs) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          stopMic();
          setProgress(100);
          submitVerification(capturedRef.current, 'live');
        }
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      stopMic();
      setError(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : 'Could not access microphone. Please grant permission or use CSV Upload.'
      );
    }
  }

  function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvFileName(file.name);
    setError(null);
    setResult(null);

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || '');
        const frames = parseVoiceCsv(text);
        if (frames.length === 0) {
          setError('No valid frequency rows found in this CSV file.');
          return;
        }
        submitVerification(frames, 'csv');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to parse CSV file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    const nums = manualInput
      .split(/[\s,;]+/)
      .map((s) => Number.parseFloat(s.trim()))
      .filter((n) => Number.isFinite(n));

    if (nums.length === 0) {
      setError('Enter one or more numeric frequencies in Hz (e.g., 112.4, 114.0, 111.2).');
      return;
    }

    const frames: VoiceFrameInput[] = nums.map((f) => ({ frequency_hz: f }));
    submitVerification(frames, 'manual');
  }

  const bandLeft = hzToGaugePct(refMinHz);
  const bandWidth = hzToGaugePct(refMaxHz) - bandLeft;
  const markerHz = result?.medianFreqHz || liveHz;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="IVR Voice Verification Gate"
    >
      <div className="w-full max-w-2xl bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-950/70 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
              <AudioWaveform className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-100">
                {loginGate
                  ? 'Phase 2 of 2: IVR Voice-Match Login'
                  : 'IVR Voice-Match Biometric Gate'}
              </h2>
              <p className="text-xs text-slate-400">
                Profile: <span className="font-semibold text-slate-200">{activeModel.speakerLabel}</span>{' '}
                (<span className="font-mono text-emerald-300">{activeModel.sourceCsv}</span>) ·{' '}
                Accepted Band: <span className="font-mono">{refMinHz}–{refMaxHz} Hz</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopMic();
              onClose();
            }}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
            aria-label="Close IVR modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 space-y-5 overflow-y-auto">
          {loginGate && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Phase 1 FIDO2 Passkey verified. Complete IVR voice verification to unlock the vault.
              </span>
            </div>
          )}

          {/* Model Health Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">Train Acc</p>
              <p className="font-mono text-sm font-bold text-slate-200">
                {(cvMetrics.trainAcceptRate * 100).toFixed(1)}%
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">5-Fold CV</p>
              <p className="font-mono text-sm font-bold text-emerald-400">
                {(cvMetrics.cvValAcceptRate * 100).toFixed(1)}%
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">Fit Gap</p>
              <p className="font-mono text-sm font-bold text-emerald-300">
                {Math.abs(cvMetrics.generalizationGap * 100).toFixed(2)}%
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">Impostor FAR</p>
              <p className="font-mono text-sm font-bold text-sky-400">
                {(cvMetrics.impostorFar * 100).toFixed(2)}%
              </p>
            </div>
          </div>

          {/* Pitch Band Gauge */}
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Frequency Match Manifold ({GAUGE_MIN}–{GAUGE_MAX} Hz)</span>
              <span className="font-mono text-emerald-400">
                Ref Median: {refMedianHz} Hz
              </span>
            </div>
            <div className="relative h-4 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="absolute top-0 bottom-0 bg-emerald-500/40 border-x border-emerald-400"
                style={{ left: `${bandLeft}%`, width: `${bandWidth}%` }}
                title={`Authorized band: ${refMinHz}–${refMaxHz} Hz`}
              />
              {markerHz !== null && (
                <div
                  className={`absolute top-0 bottom-0 w-1.5 -ml-0.5 rounded-full transition-all ${
                    result
                      ? result.verified
                        ? 'bg-emerald-300 shadow-[0_0_8px_#6ee7b7]'
                        : 'bg-red-400 shadow-[0_0_8px_#f87171]'
                      : 'bg-amber-300'
                  }`}
                  style={{ left: `${hzToGaugePct(markerHz)}%` }}
                  title={`Measured: ${markerHz} Hz`}
                />
              )}
            </div>
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>70 Hz</span>
              <span>112 Hz</span>
              <span>150 Hz</span>
              <span>185 Hz</span>
              <span>220 Hz</span>
            </div>
          </div>

          {/* Mode Tabs */}
          <div className="grid grid-cols-3 gap-2 p-1 bg-slate-950 rounded-xl border border-slate-800">
            {[
              { id: 'live', label: 'Live Mic', icon: Mic },
              { id: 'csv', label: 'Upload CSV', icon: Upload },
              { id: 'manual', label: 'Manual Hz', icon: SlidersHorizontal },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    stopMic();
                    setTab(item.id as IvrVerificationMode);
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-2 py-2 rounded-lg text-xs font-semibold transition ${
                    active
                      ? 'bg-slate-800 text-emerald-300 border border-slate-700'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* Tab Panel: Live Mic */}
          {tab === 'live' && (
            <div className="p-5 rounded-xl bg-slate-950/70 border border-slate-800 text-center space-y-4">
              <p className="text-xs text-slate-400">
                Click Start and speak a steady phrase for 3 seconds. Pitch &amp; clarity are
                extracted locally using normalized autocorrelation (MPM) and matched against the
                One-Class SVM + Regularized Gaussian model.
              </p>

              <div className="flex items-center justify-center gap-6 text-xs font-mono">
                <div className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800">
                  Pitch:{' '}
                  <span className="text-emerald-300 font-bold">
                    {liveHz !== null ? `${liveHz} Hz` : '--'}
                  </span>
                </div>
                <div className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800">
                  Clarity:{' '}
                  <span className="text-sky-300 font-bold">
                    {liveClarity !== null ? liveClarity.toFixed(3) : '--'}
                  </span>
                </div>
                <div className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800">
                  Frames: <span className="text-amber-300 font-bold">{capturedCount}</span>
                </div>
              </div>

              {recording && (
                <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-75"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              )}

              <div className="flex justify-center">
                {!recording ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={startLiveCapture}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-sm font-semibold transition"
                  >
                    {busy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Mic className="w-4 h-4" />
                    )}
                    {busy ? 'Verifying...' : 'Start 3-Second IVR Voice Check'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      stopMic();
                      if (capturedRef.current.length > 0) {
                        submitVerification(capturedRef.current, 'live');
                      }
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-sm font-semibold transition"
                  >
                    <MicOff className="w-4 h-4" />
                    Stop &amp; Verify Now
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Tab Panel: CSV Upload */}
          {tab === 'csv' && (
            <div className="p-5 rounded-xl bg-slate-950/70 border border-dashed border-slate-700 text-center space-y-3">
              <Upload className="w-7 h-7 text-emerald-400 mx-auto" />
              <p className="text-xs text-slate-300 font-medium">
                Upload a pitch frequency table (<span className="font-mono">.csv</span> with{' '}
                <span className="font-mono text-emerald-300">frequency_hz</span> &amp;{' '}
                <span className="font-mono text-emerald-300">clarity</span> columns)
              </p>
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold cursor-pointer transition">
                <Upload className="w-3.5 h-3.5" />
                {busy ? 'Analyzing CSV...' : 'Choose CSV File'}
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvFile}
                  className="hidden"
                  disabled={busy}
                />
              </label>
              {csvFileName && (
                <p className="text-[11px] font-mono text-slate-400">Loaded: {csvFileName}</p>
              )}
            </div>
          )}

          {/* Tab Panel: Manual Hz Test */}
          {tab === 'manual' && (
            <form
              onSubmit={handleManualSubmit}
              className="p-5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3"
            >
              <label className="block text-xs text-slate-300 font-medium">
                Enter sample voice frequencies (Hz, comma-separated)
              </label>
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="e.g. 112.4, 114.2, 110.8"
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none text-sm font-mono"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setManualInput(
                        `${refMedianHz.toFixed(1)}, ${(refMedianHz + 1.5).toFixed(1)}, ${(
                          refMedianHz - 1.2
                        ).toFixed(1)}, ${(refMedianHz + 0.8).toFixed(1)}`
                      )
                    }
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px] hover:bg-emerald-500/20"
                  >
                    Try Matched (~{refMedianHz.toFixed(0)} Hz)
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualInput('142.0, 145.5, 139.2, 148.1')}
                    className="px-2.5 py-1 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-[11px] hover:bg-red-500/20"
                  >
                    Try Male Impostor (~144 Hz)
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualInput('205.0, 212.4, 198.7, 215.2')}
                    className="px-2.5 py-1 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-[11px] hover:bg-red-500/20"
                  >
                    Try High Pitch (~208 Hz)
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold transition"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Activity className="w-3.5 h-3.5" />
                  )}
                  Verify Frequencies
                </button>
              </div>
            </form>
          )}

          {/* Error Banner */}
          {error && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Verification Result */}
          {result && (
            <div
              className={`p-5 rounded-xl border space-y-3 ${
                result.verified
                  ? 'bg-emerald-950/35 border-emerald-500/50'
                  : 'bg-red-950/35 border-red-500/50'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  {result.verified ? (
                    <ShieldCheck className="w-6 h-6 text-emerald-400" />
                  ) : (
                    <ShieldAlert className="w-6 h-6 text-red-400" />
                  )}
                  <div>
                    <p
                      className={`text-sm font-bold tracking-wide ${
                        result.verified ? 'text-emerald-300' : 'text-red-300'
                      }`}
                    >
                      {result.verified
                        ? `ACCESS GRANTED — ${result.speakerLabel.toUpperCase()} VERIFIED`
                        : 'TRESPASS BLOCKED — VOICE MISMATCH'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Model: {result.modelName}
                    </p>
                  </div>
                </div>
                <span
                  className={`font-mono text-lg font-extrabold px-3 py-1 rounded-lg border ${
                    result.verified
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-red-500/15 border-red-500/40 text-red-300'
                  }`}
                >
                  {result.confidenceScore}%
                </span>
              </div>

              <p className="text-xs text-slate-200 leading-relaxed">{result.reason}</p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2 rounded-lg bg-slate-950/70 border border-slate-800">
                  <p className="text-[10px] text-slate-500 uppercase">Median Pitch</p>
                  <p className="font-mono font-bold text-slate-200">{result.medianFreqHz} Hz</p>
                </div>
                <div className="p-2 rounded-lg bg-slate-950/70 border border-slate-800">
                  <p className="text-[10px] text-slate-500 uppercase">Frames Matched</p>
                  <p className="font-mono font-bold text-slate-200">
                    {result.matchedFrames}/{result.validVoicedFrames} (
                    {(result.frameMatchRatio * 100).toFixed(0)}%)
                  </p>
                </div>
                <div className="p-2 rounded-lg bg-slate-950/70 border border-slate-800">
                  <p className="text-[10px] text-slate-500 uppercase">SVM Margin</p>
                  <p className="font-mono font-bold text-slate-200">
                    {result.medianSvmDecision >= 0 ? '+' : ''}
                    {result.medianSvmDecision.toFixed(4)}
                  </p>
                </div>
                <div className="p-2 rounded-lg bg-slate-950/70 border border-slate-800">
                  <p className="text-[10px] text-slate-500 uppercase">Gaussian z-score</p>
                  <p className="font-mono font-bold text-slate-200">
                    {result.medianGaussianZ.toFixed(2)}σ
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-3 pt-1 text-[11px]">
                {[
                  { label: 'Voiced Frames', ok: result.checks.enoughFrames },
                  { label: 'Clarity Gate', ok: result.checks.clarityPassed },
                  { label: 'Match Ratio ≥ 60%', ok: result.checks.frameRatioPassed },
                  { label: 'SVM Boundary', ok: result.checks.medianSvmPassed },
                  { label: 'Gaussian Band', ok: result.checks.medianGaussianPassed },
                ].map((chk) => (
                  <span
                    key={chk.label}
                    className={`inline-flex items-center gap-1 ${
                      chk.ok ? 'text-emerald-300' : 'text-red-300'
                    }`}
                  >
                    {chk.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" />
                    )}
                    {chk.label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
