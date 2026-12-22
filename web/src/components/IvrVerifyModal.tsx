'use client';

import { useState, useRef, useEffect } from 'react';
import {
  Mic,
  MicOff,
  X,
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  Loader2,
  AudioWaveform,
  RefreshCw,
} from 'lucide-react';
import {
  aggregateAcousticSignature,
  detectPitchAndClarity,
  extractAcousticFrame,
  getModelSummary,
  VOICE_MODEL,
  type AcousticFrameFeatures,
  type AcousticSignature,
  type IvrModelSummary,
  type IvrVerificationResult,
  type VoiceFrameInput,
} from '@/lib/ivrVoiceVerify';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface IvrVerifyModalProps {
  open: boolean;
  onClose: () => void;
  caseId?: string;
  loginGate?: boolean;
  challengePhrase?: string;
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
  challengePhrase = 'SOLAR RIVER',
  modelInfo,
  onVerified,
}: IvrVerifyModalProps) {
  const activeModel = modelInfo || DEFAULT_MODEL_INFO;
  const refMinHz = activeModel.acceptedBandHz[0];
  const refMaxHz = activeModel.acceptedBandHz[1];
  const refMedianHz = activeModel.referenceMedianHz;

  const [activePhrase, setActivePhrase] = useState(challengePhrase);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [switchingPhrase, setSwitchingPhrase] = useState(false);

  const [recording, setRecording] = useState(false);
  const [progress, setProgress] = useState(0);
  const [liveHz, setLiveHz] = useState<number | null>(null);
  const [liveClarity, setLiveClarity] = useState<number | null>(null);
  const [capturedCount, setCapturedCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IvrVerificationResult | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const transcriptRef = useRef<string>('');
  const capturedRef = useRef<VoiceFrameInput[]>([]);
  const acousticRef = useRef<AcousticFrameFeatures[]>([]);

  useEffect(() => {
    if (challengePhrase) {
      setActivePhrase(challengePhrase);
    }
  }, [challengePhrase]);

  function releaseAudioResources() {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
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

  function stopRecognitionOnly() {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore if already stopped
      }
      recognitionRef.current = null;
    }
  }

  function stopAll() {
    releaseAudioResources();
    stopRecognitionOnly();
    setRecording(false);
  }

  useEffect(() => {
    if (!open) {
      releaseAudioResources();
      stopRecognitionOnly();
    }
    return () => {
      releaseAudioResources();
      stopRecognitionOnly();
    };
  }, [open]);

  if (!open) return null;

  async function handleSwitchPhrase() {
    if (!loginGate || recording || busy) return;
    setSwitchingPhrase(true);
    setError(null);
    setResult(null);
    setLiveTranscript('');
    try {
      const res = await fetch('/api/ivr/challenge', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not switch phrase');
      setActivePhrase(data.phrase);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch phrase');
    } finally {
      setSwitchingPhrase(false);
    }
  }

  async function submitVerification(
    frames: VoiceFrameInput[],
    acousticSignature: AcousticSignature | null,
    transcript: string
  ) {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/ivr/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frames,
          mode: 'live',
          caseId,
          loginGate,
          acousticSignature,
          transcript,
        }),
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

  async function finishAndSubmit() {
    releaseAudioResources();
    setRecording(false);
    setProgress(100);

    // Wait briefly for Web Speech API to flush the final spoken word
    const rec = recognitionRef.current;
    if (rec) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        rec.onend = done;
        try {
          rec.stop();
        } catch {
          done();
        }
        setTimeout(done, 450);
      });
      recognitionRef.current = null;
    }

    const sig = aggregateAcousticSignature(acousticRef.current);
    await submitVerification(capturedRef.current, sig, transcriptRef.current);
  }

  async function startLiveCapture() {
    setError(null);
    setResult(null);
    setProgress(0);
    setCapturedCount(0);
    setLiveHz(null);
    setLiveClarity(null);
    setLiveTranscript('');
    transcriptRef.current = '';
    capturedRef.current = [];
    acousticRef.current = [];

    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Microphone API is unavailable in this browser.');
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const RecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!RecognitionCtor) {
      setError('Speech recognition is not supported in this browser. Please use Chrome or Edge.');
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

      // 80 Hz High-Pass Filter strips AC / fan hum for cleaner timbre
      const hpFilter = audioCtx.createBiquadFilter();
      hpFilter.type = 'highpass';
      hpFilter.frequency.value = 80;

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 4096;

      source.connect(hpFilter);
      hpFilter.connect(analyser);

      // Start browser speech recognition for spoken phrase check
      const recognition = new RecognitionCtor();
      recognition.lang = 'en-US';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onresult = (event) => {
        let combined = '';
        for (let i = 0; i < event.results.length; i++) {
          combined += ' ' + event.results[i][0].transcript;
        }
        const cleaned = combined.trim();
        transcriptRef.current = cleaned;
        setLiveTranscript(cleaned);
      };
      recognition.onerror = () => {};
      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch {
        // ignore if already started
      }

      const timeBuf = new Float32Array(analyser.fftSize);
      const freqDbBuf = new Float32Array(analyser.frequencyBinCount);
      const durationMs = 3600;
      const startTime = Date.now();
      let lastSampleTime = 0;
      setRecording(true);

      const tick = () => {
        const now = Date.now();
        const elapsed = now - startTime;
        setProgress(Math.min(100, (elapsed / durationMs) * 100));

        if (now - lastSampleTime >= 50) {
          lastSampleTime = now;
          analyser.getFloatTimeDomainData(timeBuf);
          const pitch = detectPitchAndClarity(timeBuf.subarray(0, 2048), audioCtx.sampleRate);
          if (pitch) {
            setLiveHz(Number(pitch.frequency_hz.toFixed(1)));
            setLiveClarity(Number(pitch.clarity.toFixed(3)));
            if (pitch.clarity >= 0.7) {
              capturedRef.current.push({
                frequency_hz: pitch.frequency_hz,
                clarity: pitch.clarity,
                time_s: elapsed / 1000,
              });

              analyser.getFloatFrequencyData(freqDbBuf);
              const acousticFrame = extractAcousticFrame(
                freqDbBuf,
                audioCtx.sampleRate,
                analyser.fftSize
              );
              if (acousticFrame) {
                acousticRef.current.push(acousticFrame);
              }
              setCapturedCount(capturedRef.current.length);
            }
          }
        }

        if (elapsed < durationMs) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          void finishAndSubmit();
        }
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      stopAll();
      setError(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : 'Could not access microphone. Please grant permission and retry.'
      );
    }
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
                  ? 'Phase 2 of 2: Spoken Phrase & Voiceprint Login'
                  : '12-Factor Live IVR Biometric Gate'}
              </h2>
              <p className="text-xs text-slate-400">
                Profile:{' '}
                <span className="font-semibold text-slate-200">{activeModel.speakerLabel}</span> ·{' '}
                <span className="text-emerald-300 font-semibold">
                  Phrase Gate + ≥7/12 Biometric Factors
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopAll();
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
                Phase 1 FIDO2 Passkey verified. Speak the assigned phrase below to unlock the vault.
              </span>
            </div>
          )}

          {/* Assigned Challenge Phrase Box */}
          <div className="p-5 rounded-xl bg-slate-950 border border-emerald-500/30 text-center space-y-2">
            <p className="text-[11px] uppercase tracking-widest text-slate-400">
              Speak This Challenge Phrase Clearly
            </p>
            <p className="text-2xl sm:text-3xl font-mono font-extrabold tracking-widest text-emerald-300">
              {activePhrase}
            </p>
            <div className="flex items-center justify-center gap-4 pt-1">
              {loginGate && (
                <button
                  type="button"
                  onClick={handleSwitchPhrase}
                  disabled={recording || busy || switchingPhrase}
                  className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-emerald-300 disabled:opacity-40 transition"
                >
                  <RefreshCw className={`w-3 h-3 ${switchingPhrase ? 'animate-spin' : ''}`} />
                  Switch Phrase
                </button>
              )}
              {liveTranscript && (
                <span className="text-xs text-slate-300 font-mono">
                  Heard: &quot;<span className="text-emerald-300">{liveTranscript}</span>&quot;
                </span>
              )}
            </div>
          </div>

          {/* Pitch Band Gauge */}
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>User Pitch Manifold ({refMinHz}–{refMaxHz} Hz)</span>
              <span className="font-mono text-emerald-400">Ref Median: {refMedianHz} Hz</span>
            </div>
            <div className="relative h-4 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="absolute top-0 bottom-0 bg-emerald-500/40 border-x border-emerald-400"
                style={{ left: `${bandLeft}%`, width: `${bandWidth}%` }}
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

          {/* Live Mic Capture Controls */}
          <div className="p-5 rounded-xl bg-slate-950/70 border border-slate-800 text-center space-y-4">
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
                  {busy ? 'Verifying Phrase & Voiceprint...' : `Speak "${activePhrase}"`}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void finishAndSubmit()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-sm font-semibold transition"
                >
                  <MicOff className="w-4 h-4" />
                  Done Speaking — Verify Now
                </button>
              )}
            </div>
          </div>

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
                        : 'ACCESS DENIED — VERIFICATION FAILED'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Phrase: {result.phraseMatched ? 'MATCHED' : 'MISMATCH'} · Biometric Quorum:{' '}
                      {result.passedFactors}/{result.totalFactors} (≥7 required) · Composite:{' '}
                      {result.confidenceScore}%
                    </p>
                  </div>
                </div>
                <span
                  className={`font-mono text-base font-extrabold px-3 py-1 rounded-lg border ${
                    result.verified
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-red-500/15 border-red-500/40 text-red-300'
                  }`}
                >
                  {result.passedFactors}/{result.totalFactors} Passed
                </span>
              </div>

              <p className="text-xs text-slate-200 leading-relaxed">{result.reason}</p>

              {result.factors && result.factors.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                  {result.factors.map((f) => (
                    <div
                      key={f.id}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                        f.passed
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                          : 'bg-red-500/10 border-red-500/30 text-red-200'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        {f.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                        )}
                        <span className="truncate">{f.label}</span>
                      </span>
                      <span className="font-mono text-[10px] opacity-80 shrink-0">{f.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
