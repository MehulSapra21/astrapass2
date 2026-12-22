'use client';

import { useState, useRef, useEffect } from 'react';
import {
  Mic,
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
  extractPitchHz,
  extractVocalTractFeatures,
  getMedian,
  type BiometricProfile,
  type CybercupVerifyResponse,
} from '@/lib/cybercupVoice';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
}

interface IvrVerifyModalProps {
  open: boolean;
  onClose: () => void;
  caseId?: string;
  loginGate?: boolean;
  challengePhrase?: string;
  enrolledSummary?: { f0: number; centroid: number } | null;
  onVerified?: (result: CybercupVerifyResponse) => void;
}

export default function IvrVerifyModal({
  open,
  onClose,
  caseId,
  loginGate = false,
  challengePhrase = 'SOLAR RIVER',
  enrolledSummary,
  onVerified,
}: IvrVerifyModalProps) {
  const [activePhrase, setActivePhrase] = useState(challengePhrase);
  const [isListening, setIsListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [switchingPhrase, setSwitchingPhrase] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CybercupVerifyResponse | null>(null);

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => {
    if (challengePhrase) setActivePhrase(challengePhrase);
  }, [challengePhrase]);

  function cleanupAudio() {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    setIsListening(false);
  }

  useEffect(() => {
    if (!open) cleanupAudio();
    return () => cleanupAudio();
  }, [open]);

  if (!open) return null;

  async function handleSwitchPhrase() {
    if (!loginGate || isListening || busy) return;
    setSwitchingPhrase(true);
    setError(null);
    setResult(null);
    setStatusMsg(null);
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

  // Exact CyberCup listenAndVerify logic
  async function listenAndVerify() {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      webkitAudioContext?: typeof AudioContext;
    };
    const SpeechRecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRecognitionCtor) {
      setError('Use Chrome or Edge for Web Speech API.');
      return;
    }

    setError(null);
    setResult(null);
    setStatusMsg(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;

      const AudioCtx = window.AudioContext || win.webkitAudioContext!;
      const audioContext = new AudioCtx();
      audioCtxRef.current = audioContext;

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
      intervalRef.current = interval;

      const recognition = new SpeechRecognitionCtor();
      recognition.lang = 'en-US';
      recognition.interimResults = false;
      recognitionRef.current = recognition;

      recognition.onstart = () => {
        setIsListening(true);
        setStatusMsg(`Listening... Speak "${activePhrase}" clearly at your normal pitch.`);
      };

      recognition.onresult = async (event) => {
        cleanupAudio();

        if (voicedFrames < 3) {
          setError('Audio too brief to extract Hz biometrics. Speak clearly and try again.');
          return;
        }

        const liveProfile: BiometricProfile = {
          f0: getMedian(pitchSamples),
          centroid: getMedian(centroidSamples),
          formantDiffs: Array.from(diffsAccumulator).map((v) => v / voicedFrames),
        };

        const transcript = event.results[0][0].transcript;
        setStatusMsg(`Heard "${transcript}" (${liveProfile.f0.toFixed(1)} Hz). Verifying...`);
        setBusy(true);

        try {
          const resp = await fetch('/api/ivr/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              transcript,
              voiceprint: liveProfile,
              loginGate,
              caseId,
            }),
          });
          const data = (await resp.json()) as CybercupVerifyResponse;
          setResult(data);
          if (!data.verified && data.error) {
            setError(data.error);
          }
          if (onVerified) onVerified(data);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Verification request failed.');
        } finally {
          setBusy(false);
        }
      };

      recognition.onerror = (event) => {
        cleanupAudio();
        setError(`Audio stream lost: ${event.error}. Please click and speak again.`);
      };

      recognition.start();
    } catch {
      cleanupAudio();
      setError('Microphone permission denied.');
    }
  }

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
                Phase 2 of 2: Acoustic Biometric IVR Login
              </h2>
              <p className="text-xs text-slate-400">
                {enrolledSummary
                  ? `Enrolled Baseline: ${enrolledSummary.f0.toFixed(1)} Hz · Centroid ${enrolledSummary.centroid.toFixed(0)} Hz · ≥7/12 Required`
                  : '12-Point Sub-Hz Vocal Tract Verification (≥7/12 Required)'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              cleanupAudio();
              onClose();
            }}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
            aria-label="Close IVR modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5 overflow-y-auto">
          {loginGate && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Phase 1 FIDO2 Passkey verified. Speak the cipher phrase below at your normal pitch.
              </span>
            </div>
          )}

          {/* Cipher Phrase Card */}
          <div className="p-5 rounded-xl bg-slate-950 border border-emerald-500/30 text-center space-y-2">
            <p className="text-[11px] uppercase tracking-widest text-slate-400">
              Speak This Cipher Phrase Clearly
            </p>
            <p className="text-2xl sm:text-3xl font-mono font-extrabold tracking-widest text-emerald-300">
              {activePhrase}
            </p>
            {loginGate && (
              <button
                type="button"
                onClick={handleSwitchPhrase}
                disabled={isListening || busy || switchingPhrase}
                className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-emerald-300 disabled:opacity-40 transition pt-1"
              >
                <RefreshCw className={`w-3 h-3 ${switchingPhrase ? 'animate-spin' : ''}`} />
                Switch Phrase
              </button>
            )}
          </div>

          {/* Listen Button */}
          <div className="flex flex-col items-center gap-3">
            <button
              type="button"
              disabled={isListening || busy}
              onClick={listenAndVerify}
              className={`w-full py-3.5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition ${
                isListening
                  ? 'bg-red-600 animate-pulse text-white'
                  : 'bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white'
              }`}
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Mic className="w-4 h-4" />
              )}
              {isListening
                ? `Listening... Say "${activePhrase}"`
                : busy
                ? 'Evaluating 12 Biometric Tests...'
                : `Click & Speak "${activePhrase}"`}
            </button>

            {statusMsg && !error && !result && (
              <p className="text-xs text-slate-300 text-center">{statusMsg}</p>
            )}
          </div>

          {/* Error Banner */}
          {error && !result?.tests && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* 12-Test Scorecard */}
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
                        ? 'IDENTITY CONFIRMED — ACCESS GRANTED'
                        : 'INTRUDER BLOCKED — VERIFICATION FAILED'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {result.spokenTranscript ? `Heard: "${result.spokenTranscript}" · ` : ''}
                      {result.incomingF0 !== undefined ? `Pitch: ${result.incomingF0} Hz · ` : ''}
                      {result.compositeScore !== undefined
                        ? `Confidence: ${result.compositeScore}%`
                        : ''}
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
                  {result.passedCount}/{result.totalTests} Passed
                </span>
              </div>

              <p className="text-xs text-slate-200 leading-relaxed">
                {result.verified ? result.message : result.error}
              </p>

              {result.tests && result.tests.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                  {result.tests.map((t) => (
                    <div
                      key={t.id}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                        t.passed
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                          : 'bg-red-500/10 border-red-500/30 text-red-200'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        {t.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                        )}
                        <span className="truncate">
                          {t.id}. {t.name}
                        </span>
                      </span>
                      <span className="font-mono text-[10px] opacity-80 shrink-0">{t.detail}</span>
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
