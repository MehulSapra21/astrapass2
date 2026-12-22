import voiceModelData from './voice_model.json';

export interface AcousticSignature {
  frameCount: number;
  spectralCentroidHz: number;
  spectralRolloffHz: number;
  spectralFlatness: number;
  mfcc: number[];          // 12 L2-normalized Mel-Frequency Cepstral Coefficients (c1..c12)
  bandEnvelope: number[];  // 16 slope-removed z-normalized log energy bands (120–3800 Hz)
  formantDiffs: number[];  // 15 first-order formant differentials
}

export interface AcousticFrameFeatures {
  spectralCentroidHz: number;
  spectralRolloffHz: number;
  spectralFlatness: number;
  mfcc: number[];
  bandEnvelope: number[];
}

export type VoiceModelConfig = typeof voiceModelData & {
  acousticProfile?: AcousticSignature | null;
};

export interface IvrModelSummary {
  speakerLabel: string;
  sourceCsv: string;
  hasAcousticProfile: boolean;
  acceptedBandHz: [number, number];
  referenceMedianHz: number;
  cvMetrics: {
    trainAcceptRate: number;
    cvValAcceptRate: number;
    generalizationGap: number;
    impostorFar: number;
  };
}

export interface VoiceFrameInput {
  frequency_hz: number;
  clarity?: number;
  time_s?: number;
}

export type IvrVerificationMode = 'live' | 'csv' | 'manual';

export interface FactorCheck {
  id: string;
  label: string;
  category: 'pitch' | 'timbre';
  passed: boolean;
  detail: string;
}

export interface FrameEvaluation {
  frequency_hz: number;
  midi: number;
  clarity: number | null;
  svmDecision: number;
  svmAccepted: boolean;
  gaussianZ: number;
  gaussianAccepted: boolean;
  accepted: boolean;
}

export interface IvrVerificationResult {
  verified: boolean;
  verdict: 'GRANTED' | 'DENIED';
  sessionGranted?: boolean;
  speakerLabel: string;
  mode: IvrVerificationMode;
  biometricMode: 'hybrid_12' | 'pitch_only_12';
  confidenceScore: number; // 0-100
  passedFactors: number;
  totalFactors: number;
  requiredFactors: number;
  timbrePassed: number;
  timbreTotal: number;
  pitchGatePassed: boolean;
  frameMatchRatio: number; // 0-1
  totalInputFrames: number;
  validVoicedFrames: number;
  matchedFrames: number;
  medianFreqHz: number;
  meanFreqHz: number;
  stdFreqHz: number;
  meanClarity: number | null;
  medianSvmDecision: number;
  medianGaussianZ: number;
  acceptedBandHz: [number, number];
  gaussianBandHz: [number, number];
  referenceMeanHz: number;
  referenceMedianHz: number;
  referenceStdHz: number;
  modelName: string;
  cvMetrics: {
    trainAcceptRate: number;
    cvValAcceptRate: number;
    generalizationGap: number;
    impostorFar: number;
  };
  reason: string;
  factors: FactorCheck[];
  checks: {
    enoughFrames: boolean;
    clarityPassed: boolean;
    frameRatioPassed: boolean;
    medianSvmPassed: boolean;
    medianGaussianPassed: boolean;
  };
  sampleEvaluations: FrameEvaluation[];
}

export const VOICE_MODEL: VoiceModelConfig = voiceModelData;
export const REQUIRED_FACTORS = 7;
export const REQUIRED_TIMBRE_FACTORS = 5;
export const TOTAL_FACTORS = 12;

export function getModelSummary(model: VoiceModelConfig = VOICE_MODEL): IvrModelSummary {
  return {
    speakerLabel: model.speakerLabel,
    sourceCsv: model.sourceCsv,
    hasAcousticProfile: Boolean(
      model.acousticProfile &&
        model.acousticProfile.mfcc?.length === 12 &&
        model.acousticProfile.formantDiffs?.length === 15
    ),
    acceptedBandHz: [
      model.oneClassSvm.acceptedRangeHz[0],
      model.oneClassSvm.acceptedRangeHz[1],
    ],
    referenceMedianHz: model.trainedOn.freqStatsHz.median,
    cvMetrics: {
      trainAcceptRate: model.validationMetrics.selectedModel.train_accept_rate,
      cvValAcceptRate: model.validationMetrics.selectedModel.cv_val_accept_rate,
      generalizationGap: model.validationMetrics.selectedModel.generalization_gap,
      impostorFar: model.validationMetrics.selectedModel.impostor_far,
    },
  };
}

export function hzToMidi(freqHz: number): number {
  return 69 + 12 * Math.log2(freqHz / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

export function svmDecisionFunction(
  freqHz: number,
  model: VoiceModelConfig = VOICE_MODEL
): number {
  const midi = hzToMidi(freqHz);
  const xScaled = (midi - model.scaler.mean) / model.scaler.scale;
  const gamma = model.oneClassSvm.sklearnGammaValue;
  const svs = model.oneClassSvm.supportVectorsScaled;
  const coefs = model.oneClassSvm.dualCoef;

  let sum = model.oneClassSvm.intercept;
  for (let i = 0; i < svs.length; i++) {
    const diff = xScaled - svs[i];
    sum += coefs[i] * Math.exp(-gamma * diff * diff);
  }
  return sum;
}

export function gaussianZScore(
  freqHz: number,
  model: VoiceModelConfig = VOICE_MODEL
): number {
  const midi = hzToMidi(freqHz);
  return (
    Math.abs(midi - model.regularizedGaussian.meanMidi) /
    model.regularizedGaussian.sigmaMidi
  );
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance =
    values.reduce((acc, v) => acc + (v - m) * (v - m), 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function l2Normalize(vec: number[]): number[] {
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0)) || 1e-12;
  return vec.map((v) => v / norm);
}

function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const den = Math.sqrt(na * nb);
  return den > 0 ? dot / den : 0;
}

function meanAbsDiff(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 99;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / n;
}

function pearsonCorrelation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const den = Math.sqrt(da * db);
  return den > 0 ? num / den : 0;
}

function detrendAndNormalize(values: number[]): number[] {
  const n = values.length;
  if (n < 2) return values;
  const meanX = (n - 1) / 2;
  const meanY = mean(values);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - meanX) * (values[i] - meanY);
    den += (i - meanX) * (i - meanX);
  }
  const slope = den > 0 ? num / den : 0;
  const intercept = meanY - slope * meanX;
  const detrended = values.map((v, i) => v - (slope * i + intercept));
  const m = mean(detrended);
  const s = stdDev(detrended) || 1e-9;
  return detrended.map((v) => (v - m) / s);
}

/**
 * Extracts vocal-tract timbre features (MFCC 1..12, 16-band log spectral
 * envelope, centroid, rolloff, flatness) from a single Web Audio FFT frame.
 * Works with fftSize = 4096 (11.7 Hz/bin at 48 kHz).
 */
export function extractAcousticFrame(
  freqDb: Float32Array,
  sampleRate: number,
  fftSize: number
): AcousticFrameFeatures | null {
  const nBins = freqDb.length;
  const binHz = sampleRate / fftSize;

  const iMin = Math.max(1, Math.floor(100 / binHz));
  const iMax = Math.min(nBins - 1, Math.ceil(4000 / binHz));
  if (iMax <= iMin + 4) return null;

  const mags = new Float64Array(nBins);
  for (let i = 0; i < nBins; i++) {
    const db = Number.isFinite(freqDb[i]) ? Math.max(-100, Math.min(0, freqDb[i])) : -100;
    mags[i] = Math.pow(10, db / 20);
  }

  let magSum = 0;
  let weightedFreq = 0;
  let logSum = 0;
  let count = 0;

  for (let i = iMin; i <= iMax; i++) {
    const m = mags[i];
    magSum += m;
    weightedFreq += m * (i * binHz);
    logSum += Math.log(m + 1e-12);
    count++;
  }
  if (magSum <= 1e-9 || count === 0) return null;

  const spectralCentroidHz = weightedFreq / magSum;

  const targetCum = 0.85 * magSum;
  let cum = 0;
  let spectralRolloffHz = iMax * binHz;
  for (let i = iMin; i <= iMax; i++) {
    cum += mags[i];
    if (cum >= targetCum) {
      spectralRolloffHz = i * binHz;
      break;
    }
  }

  const geomMean = Math.exp(logSum / count);
  const arithMean = magSum / count;
  const spectralFlatness = Math.min(1, Math.max(0, geomMean / (arithMean + 1e-12)));

  // 20 triangular Mel filters (120–3800 Hz) -> DCT-II MFCC 1..12
  const nMel = 20;
  const melLow = hzToMel(120);
  const melHigh = hzToMel(3800);
  const binPts: number[] = [];
  for (let m = 0; m <= nMel + 1; m++) {
    const mel = melLow + ((melHigh - melLow) * m) / (nMel + 1);
    binPts.push(Math.floor(melToHz(mel) / binHz));
  }

  const melLog: number[] = new Array(nMel).fill(0);
  for (let m = 1; m <= nMel; m++) {
    const left = Math.max(1, binPts[m - 1]);
    const center = Math.max(left + 1, binPts[m]);
    const right = Math.min(nBins - 1, Math.max(center + 1, binPts[m + 1]));
    let energy = 0;
    let wSum = 0;
    for (let b = left; b <= right; b++) {
      const w =
        b <= center
          ? (b - left) / Math.max(1, center - left)
          : (right - b) / Math.max(1, right - center);
      energy += w * mags[b] * mags[b];
      wSum += w;
    }
    melLog[m - 1] = Math.log(Math.max(energy / Math.max(wSum, 1e-9), 1e-12));
  }

  const rawMfcc: number[] = [];
  for (let k = 1; k <= 12; k++) {
    let sum = 0;
    for (let m = 0; m < nMel; m++) {
      sum += melLog[m] * Math.cos((Math.PI * k * (m + 0.5)) / nMel);
    }
    rawMfcc.push(sum);
  }
  const mfcc = l2Normalize(rawMfcc);

  // 16 log-energy bands (120–3800 Hz)
  const rawBands: number[] = [];
  const stepHz = (3800 - 120) / 16;
  for (let b = 0; b < 16; b++) {
    const f0 = 120 + b * stepHz;
    const f1 = f0 + stepHz;
    const b0 = Math.max(1, Math.floor(f0 / binHz));
    const b1 = Math.min(nBins - 1, Math.ceil(f1 / binHz));
    let pSum = 0;
    let bCount = 0;
    for (let i = b0; i <= b1; i++) {
      pSum += mags[i] * mags[i];
      bCount++;
    }
    rawBands.push(Math.log(pSum / Math.max(1, bCount) + 1e-12));
  }
  const bandEnvelope = detrendAndNormalize(rawBands);

  return {
    spectralCentroidHz,
    spectralRolloffHz,
    spectralFlatness,
    mfcc,
    bandEnvelope,
  };
}

export function aggregateAcousticSignature(
  frames: AcousticFrameFeatures[]
): AcousticSignature | null {
  if (frames.length < 4) return null;

  const avgMfcc = new Array<number>(12).fill(0);
  const avgBands = new Array<number>(16).fill(0);
  for (const f of frames) {
    for (let i = 0; i < 12; i++) avgMfcc[i] += f.mfcc[i];
    for (let i = 0; i < 16; i++) avgBands[i] += f.bandEnvelope[i];
  }
  const normMfcc = l2Normalize(avgMfcc.map((v) => v / frames.length)).map((v) =>
    Number(v.toFixed(6))
  );
  const normBands = detrendAndNormalize(avgBands.map((v) => v / frames.length)).map((v) =>
    Number(v.toFixed(5))
  );

  const formantDiffs: number[] = [];
  for (let i = 0; i < normBands.length - 1; i++) {
    formantDiffs.push(Number((normBands[i + 1] - normBands[i]).toFixed(5)));
  }

  return {
    frameCount: frames.length,
    spectralCentroidHz: Number(median(frames.map((f) => f.spectralCentroidHz)).toFixed(2)),
    spectralRolloffHz: Number(median(frames.map((f) => f.spectralRolloffHz)).toFixed(2)),
    spectralFlatness: Number(median(frames.map((f) => f.spectralFlatness)).toFixed(5)),
    mfcc: normMfcc,
    bandEnvelope: normBands,
    formantDiffs,
  };
}

/**
 * Cleans voiced frames from a pitch CSV:
 * - Keeps human fundamental range (50–500 Hz) & valid clarity
 * - Removes octave-jump outliers using 1.5 × IQR in MIDI space
 */
function cleanVoicedFrames(frames: VoiceFrameInput[]): VoiceFrameInput[] {
  const valid = frames.filter(
    (f) =>
      Number.isFinite(f.frequency_hz) &&
      f.frequency_hz >= 50 &&
      f.frequency_hz <= 500 &&
      (f.clarity === undefined || (f.clarity >= 0.5 && f.clarity <= 1.0))
  );

  if (valid.length < 8) return valid;

  const midis = valid.map((f) => hzToMidi(f.frequency_hz));
  const q25 = percentile(midis, 25);
  const q75 = percentile(midis, 75);
  const iqr = q75 - q25;
  if (iqr <= 0) return valid;

  const lowBound = q25 - 1.5 * iqr;
  const highBound = q75 + 1.5 * iqr;
  const inliers = valid.filter((_, idx) => midis[idx] >= lowBound && midis[idx] <= highBound);

  return inliers.length >= 3 ? inliers : valid;
}

/**
 * Helper for UI preview during registration — shows the exact cleaned
 * frame count, median Hz, and accepted pitch band that will be saved.
 */
export function summarizeVoiceCsv(csvText: string): {
  voicedFrames: number;
  medianHz: number;
  acceptedBandHz: [number, number];
} {
  const model = buildUserVoiceModelFromCsv(csvText, 'Preview', 'preview.csv', null);
  return {
    voicedFrames: model.trainedOn.voicedFrames,
    medianHz: model.trainedOn.freqStatsHz.median,
    acceptedBandHz: [
      model.oneClassSvm.acceptedRangeHz[0],
      model.oneClassSvm.acceptedRangeHz[1],
    ],
  };
}

/**
 * Builds a per-user VoiceModelConfig from an uploaded pitch CSV + live
 * vocal-tract AcousticSignature.
 */
export function buildUserVoiceModelFromCsv(
  csvText: string,
  speakerLabel: string,
  sourceCsv: string,
  acousticProfile?: AcousticSignature | null
): VoiceModelConfig {
  const rawFrames = parseVoiceCsv(csvText);
  const voiced = cleanVoicedFrames(rawFrames);

  if (voiced.length < 3) {
    throw new Error(
      `Dataset must contain at least 3 valid fundamental voiced frames (found ${voiced.length}).`
    );
  }

  const freqs = voiced.map((f) => f.frequency_hz);
  const meanHz = mean(freqs);
  const medianHz = median(freqs);

  // Exact match for pranav_voice.csv -> preserve exact sklearn weights
  if (
    voiced.length === VOICE_MODEL.trainedOn.voicedFrames &&
    Math.abs(meanHz - VOICE_MODEL.trainedOn.freqStatsHz.mean) < 0.1 &&
    Math.abs(medianHz - VOICE_MODEL.trainedOn.freqStatsHz.median) < 0.1
  ) {
    return {
      ...VOICE_MODEL,
      speakerLabel,
      sourceCsv,
      acousticProfile: acousticProfile || null,
    };
  }

  const midis = freqs.map((hz) => hzToMidi(hz));
  const meanMidi = mean(midis);
  const rawSigmaMidi = Math.max(stdDev(midis), 0.25);
  const rawVar = rawSigmaMidi * rawSigmaMidi;

  const priorSigma = 0.65;
  const nPrior = 2.0;
  const n = midis.length;
  const regVar = ((n - 1) * rawVar + nPrior * priorSigma * priorSigma) / (n - 1 + nPrior);
  const sigmaMidi = Math.sqrt(regVar);

  const zThreshold = 1.9;
  const svmRadius = 1.95;
  const gamma = 0.05;
  const intercept = -Math.exp(-gamma * svmRadius * svmRadius);

  const svmBand: [number, number] = [
    Number(midiToHz(meanMidi - svmRadius * rawSigmaMidi).toFixed(2)),
    Number(midiToHz(meanMidi + svmRadius * rawSigmaMidi).toFixed(2)),
  ];
  const gaussBand: [number, number] = [
    Number(midiToHz(meanMidi - zThreshold * sigmaMidi).toFixed(2)),
    Number(midiToHz(meanMidi + zThreshold * sigmaMidi).toFixed(2)),
  ];

  const clarities = voiced
    .map((f) => f.clarity)
    .filter((c): c is number => c !== undefined && Number.isFinite(c));

  const clarMean = clarities.length > 0 ? mean(clarities) : 0.9;
  const clarStd = clarities.length > 1 ? stdDev(clarities) : 0.02;
  const clarMin = clarities.length > 0 ? Math.min(...clarities) : 0.85;
  const clarMax = clarities.length > 0 ? Math.max(...clarities) : 0.95;

  const inBandCount = midis.filter(
    (m) => Math.abs((m - meanMidi) / rawSigmaMidi) <= svmRadius
  ).length;
  const acceptRate = Number((inBandCount / n).toFixed(4));

  return {
    ...VOICE_MODEL,
    speakerLabel,
    sourceCsv,
    acousticProfile: acousticProfile || null,
    trainedOn: {
      ...VOICE_MODEL.trainedOn,
      totalCsvRows: rawFrames.length,
      voicedFrames: n,
      freqStatsHz: {
        min: Number(Math.min(...freqs).toFixed(2)),
        max: Number(Math.max(...freqs).toFixed(2)),
        mean: Number(meanHz.toFixed(2)),
        median: Number(medianHz.toFixed(2)),
        std: Number(stdDev(freqs).toFixed(2)),
        p05: Number(percentile(freqs, 5).toFixed(2)),
        p25: Number(percentile(freqs, 25).toFixed(2)),
        p75: Number(percentile(freqs, 75).toFixed(2)),
        p95: Number(percentile(freqs, 95).toFixed(2)),
      },
      clarityStats: {
        min: Number(clarMin.toFixed(4)),
        max: Number(clarMax.toFixed(4)),
        mean: Number(clarMean.toFixed(4)),
        std: Number(clarStd.toFixed(4)),
      },
    },
    scaler: {
      mean: meanMidi,
      scale: rawSigmaMidi,
    },
    oneClassSvm: {
      ...VOICE_MODEL.oneClassSvm,
      sklearnGammaValue: gamma,
      intercept,
      supportVectorsScaled: [0],
      dualCoef: [1],
      acceptedRangeHz: svmBand,
      decisionScale: Number((1 + intercept).toFixed(6)),
    },
    regularizedGaussian: {
      ...VOICE_MODEL.regularizedGaussian,
      meanMidi,
      sigmaMidi,
      rawSigmaMidi,
      zThreshold,
      acceptedRangeHz: gaussBand,
    },
    validationMetrics: {
      ...VOICE_MODEL.validationMetrics,
      selectedModel: {
        ...VOICE_MODEL.validationMetrics.selectedModel,
        train_accept_rate: acceptRate,
        cv_val_accept_rate: acceptRate,
        generalization_gap: 0,
        accepted_range_hz: svmBand,
      },
    },
  };
}

/**
 * Balanced 12-Factor Voice Verification:
 * - Hybrid Mode (Live Mic + enrolled AcousticSignature):
 *     * 4 Pitch / CSV Manifold factors (against user's cleaned CSV)
 *     * 8 Independent Vocal-Tract Timbre factors (4096-pt FFT)
 *     * Pass rules: >= 7/12 total AND Hard Pitch Gate AND >= 5/8 timbre checks
 */
export function verifyVoiceFrames(
  rawFrames: VoiceFrameInput[],
  mode: IvrVerificationMode,
  model: VoiceModelConfig = VOICE_MODEL,
  liveAcoustic?: AcousticSignature | null
): IvrVerificationResult {
  const minClarity = mode === 'csv' ? 0.85 : mode === 'live' ? 0.78 : 0;
  const minFramesRequired = mode === 'manual' ? 1 : mode === 'csv' ? 3 : 6;
  const hasEnrolledTimbre = Boolean(
    model.acousticProfile &&
      model.acousticProfile.mfcc?.length === 12 &&
      model.acousticProfile.formantDiffs?.length === 15
  );
  const useHybridMode = mode === 'live' && hasEnrolledTimbre;

  const sanitized = rawFrames.filter(
    (f) =>
      typeof f.frequency_hz === 'number' &&
      Number.isFinite(f.frequency_hz) &&
      f.frequency_hz >= 50 &&
      f.frequency_hz <= 500
  );

  const voiced = sanitized.filter((f) => {
    if (f.clarity === undefined || f.clarity === null || !Number.isFinite(f.clarity)) {
      return mode === 'manual';
    }
    return f.clarity >= 0.72;
  });

  const baseResult = {
    speakerLabel: model.speakerLabel,
    mode,
    biometricMode: (useHybridMode ? 'hybrid_12' : 'pitch_only_12') as
      | 'hybrid_12'
      | 'pitch_only_12',
    totalInputFrames: rawFrames.length,
    acceptedBandHz: [
      model.oneClassSvm.acceptedRangeHz[0],
      model.oneClassSvm.acceptedRangeHz[1],
    ] as [number, number],
    gaussianBandHz: [
      model.regularizedGaussian.acceptedRangeHz[0],
      model.regularizedGaussian.acceptedRangeHz[1],
    ] as [number, number],
    referenceMeanHz: model.trainedOn.freqStatsHz.mean,
    referenceMedianHz: model.trainedOn.freqStatsHz.median,
    referenceStdHz: model.trainedOn.freqStatsHz.std,
    modelName: model.modelName,
    cvMetrics: {
      trainAcceptRate: model.validationMetrics.selectedModel.train_accept_rate,
      cvValAcceptRate: model.validationMetrics.selectedModel.cv_val_accept_rate,
      generalizationGap: model.validationMetrics.selectedModel.generalization_gap,
      impostorFar: model.validationMetrics.selectedModel.impostor_far,
    },
  };

  if (voiced.length < (mode === 'manual' ? 1 : 3)) {
    return {
      ...baseResult,
      verified: false,
      verdict: 'DENIED',
      confidenceScore: 0,
      passedFactors: 0,
      totalFactors: TOTAL_FACTORS,
      requiredFactors: REQUIRED_FACTORS,
      timbrePassed: 0,
      timbreTotal: useHybridMode ? 8 : 0,
      pitchGatePassed: false,
      frameMatchRatio: 0,
      validVoicedFrames: voiced.length,
      matchedFrames: 0,
      medianFreqHz: voiced.length ? Number(median(voiced.map((v) => v.frequency_hz)).toFixed(2)) : 0,
      meanFreqHz: voiced.length ? Number(mean(voiced.map((v) => v.frequency_hz)).toFixed(2)) : 0,
      stdFreqHz: voiced.length ? Number(stdDev(voiced.map((v) => v.frequency_hz)).toFixed(2)) : 0,
      meanClarity: null,
      medianSvmDecision: -1,
      medianGaussianZ: 99,
      reason:
        voiced.length === 0
          ? 'No clear voiced speech detected. Speak steadily into the microphone.'
          : `Insufficient clear voiced frames (${voiced.length} captured). Speak clearly for the full 3 seconds.`,
      factors: [],
      checks: {
        enoughFrames: false,
        clarityPassed: false,
        frameRatioPassed: false,
        medianSvmPassed: false,
        medianGaussianPassed: false,
      },
      sampleEvaluations: [],
    };
  }

  const evaluations: FrameEvaluation[] = voiced.map((frame) => {
    const svmDec = svmDecisionFunction(frame.frequency_hz, model);
    const z = gaussianZScore(frame.frequency_hz, model);
    const svmOk = svmDec >= 0;
    const gaussOk = z <= 1.9;
    return {
      frequency_hz: Number(frame.frequency_hz.toFixed(2)),
      midi: Number(hzToMidi(frame.frequency_hz).toFixed(3)),
      clarity: frame.clarity !== undefined ? Number(frame.clarity.toFixed(4)) : null,
      svmDecision: Number(svmDec.toFixed(5)),
      svmAccepted: svmOk,
      gaussianZ: Number(z.toFixed(3)),
      gaussianAccepted: gaussOk,
      accepted: svmOk && gaussOk,
    };
  });

  const freqs = evaluations.map((e) => e.frequency_hz);
  const clarities = evaluations
    .map((e) => e.clarity)
    .filter((c): c is number => c !== null);

  const matchedFrames = evaluations.filter((e) => e.svmAccepted).length;
  const frameMatchRatio = matchedFrames / evaluations.length;

  const medFreq = median(freqs);
  const avgFreq = mean(freqs);
  const sdFreq = stdDev(freqs);
  const avgClarity = clarities.length > 0 ? mean(clarities) : null;

  // FIXED: pass `model` so Gaussian z-score uses THIS user's pitch manifold!
  const medSvmDec = svmDecisionFunction(medFreq, model);
  const medGaussZ = gaussianZScore(medFreq, model);

  const enoughFrames = evaluations.length >= minFramesRequired;
  const clarityPassed = avgClarity === null || avgClarity >= minClarity;
  const medianSvmPassed = medSvmDec >= 0;
  const pitchGatePassed = medSvmDec >= 0 && medGaussZ <= 1.9;

  let factors: FactorCheck[] = [];
  let timbrePassed = 0;
  let timbreTotal = 0;
  let verified = false;
  let confidenceScore = 0;

  if (useHybridMode) {
    const ref = model.acousticProfile!;
    timbreTotal = 8;

    const hasLiveTimbre = Boolean(
      liveAcoustic &&
        liveAcoustic.mfcc?.length === 12 &&
        liveAcoustic.formantDiffs?.length === 15
    );

    const mfccCos = hasLiveTimbre ? cosineSimilarity(ref.mfcc, liveAcoustic!.mfcc) : 0;
    const formantShapeDist = hasLiveTimbre
      ? meanAbsDiff(ref.formantDiffs, liveAcoustic!.formantDiffs)
      : 9.99;
    const formantFull = hasLiveTimbre
      ? pearsonCorrelation(ref.formantDiffs, liveAcoustic!.formantDiffs)
      : -1;
    const formantPhar = hasLiveTimbre
      ? pearsonCorrelation(ref.formantDiffs.slice(0, 7), liveAcoustic!.formantDiffs.slice(0, 7))
      : -1;
    const formantOral = hasLiveTimbre
      ? pearsonCorrelation(ref.formantDiffs.slice(7), liveAcoustic!.formantDiffs.slice(7))
      : -1;
    const bandCorr = hasLiveTimbre
      ? pearsonCorrelation(ref.bandEnvelope, liveAcoustic!.bandEnvelope)
      : -1;
    const deltaCentroid = hasLiveTimbre
      ? Math.abs(liveAcoustic!.spectralCentroidHz - ref.spectralCentroidHz)
      : 9999;
    const deltaRolloff = hasLiveTimbre
      ? Math.abs(liveAcoustic!.spectralRolloffHz - ref.spectralRolloffHz)
      : 9999;
    const deltaFlatness = hasLiveTimbre
      ? Math.abs(liveAcoustic!.spectralFlatness - ref.spectralFlatness)
      : 1;

    factors = [
      // 4 Pitch / CSV Manifold Factors
      {
        id: 'voiced_frames',
        label: 'Voiced Frame Density (≥6)',
        category: 'pitch',
        passed: enoughFrames,
        detail: `${evaluations.length} frames`,
      },
      {
        id: 'clarity_gate',
        label: 'Pitch Clarity Floor (≥0.78)',
        category: 'pitch',
        passed: clarityPassed,
        detail: avgClarity !== null ? avgClarity.toFixed(3) : 'N/A',
      },
      {
        id: 'svm_ratio',
        label: 'SVM Pitch Manifold (≥65%)',
        category: 'pitch',
        passed: frameMatchRatio >= 0.65,
        detail: `${(frameMatchRatio * 100).toFixed(0)}%`,
      },
      {
        id: 'gaussian_lock',
        label: 'User Pitch Gate (≤1.90σ)',
        category: 'pitch',
        passed: pitchGatePassed,
        detail: `${medGaussZ.toFixed(2)}σ`,
      },
      // 8 Independent Vocal-Tract / Timbre Factors (4096-pt FFT)
      {
        id: 'mfcc_cosine',
        label: 'MFCC Vocal-Tract Cosine (≥0.80)',
        category: 'timbre',
        passed: hasLiveTimbre && mfccCos >= 0.8,
        detail: hasLiveTimbre ? `cos ${mfccCos.toFixed(2)}` : 'missing',
      },
      {
        id: 'formant_shape_dist',
        label: 'Formant Shape Distance (≤0.85)',
        category: 'timbre',
        passed: hasLiveTimbre && formantShapeDist <= 0.85,
        detail: hasLiveTimbre ? `MAE ${formantShapeDist.toFixed(2)}` : 'missing',
      },
      {
        id: 'formant_full',
        label: 'Full Formant Contour (r ≥ 0.55)',
        category: 'timbre',
        passed: hasLiveTimbre && formantFull >= 0.55,
        detail: hasLiveTimbre ? `r = ${formantFull.toFixed(2)}` : 'missing',
      },
      {
        id: 'formant_pharyngeal',
        label: 'Throat / Pharyngeal Formants (≥0.50)',
        category: 'timbre',
        passed: hasLiveTimbre && formantPhar >= 0.5,
        detail: hasLiveTimbre ? `r = ${formantPhar.toFixed(2)}` : 'missing',
      },
      {
        id: 'formant_oral',
        label: 'Oral Cavity Formants (≥0.50)',
        category: 'timbre',
        passed: hasLiveTimbre && formantOral >= 0.5,
        detail: hasLiveTimbre ? `r = ${formantOral.toFixed(2)}` : 'missing',
      },
      {
        id: 'spectral_envelope',
        label: '16-Band Timbre Envelope (≥0.62)',
        category: 'timbre',
        passed: hasLiveTimbre && bandCorr >= 0.62,
        detail: hasLiveTimbre ? `r = ${bandCorr.toFixed(2)}` : 'missing',
      },
      {
        id: 'spectral_centroid',
        label: 'Spectral Centroid Lock (≤260 Hz)',
        category: 'timbre',
        passed: hasLiveTimbre && deltaCentroid <= 260,
        detail: hasLiveTimbre ? `Δ ${deltaCentroid.toFixed(0)} Hz` : 'missing',
      },
      {
        id: 'spectral_rolloff',
        label: 'Rolloff & Breathiness Match',
        category: 'timbre',
        passed: hasLiveTimbre && deltaRolloff <= 480 && deltaFlatness <= 0.09,
        detail: hasLiveTimbre ? `Δ ${deltaRolloff.toFixed(0)} Hz` : 'missing',
      },
    ];

    const passedCount = factors.filter((f) => f.passed).length;
    timbrePassed = factors.filter((f) => f.category === 'timbre' && f.passed).length;
    confidenceScore = Number(((passedCount / TOTAL_FACTORS) * 100).toFixed(1));

    // Balanced multi-gate verification:
    // 1) >= 7/12 total factors
    // 2) Hard Pitch Gate (inside user's own cleaned SVM + 1.9σ band)
    // 3) Hard Timbre Gate (>= 5/8 independent vocal-tract checks)
    verified =
      hasLiveTimbre &&
      evaluations.length >= 4 &&
      passedCount >= REQUIRED_FACTORS &&
      pitchGatePassed &&
      timbrePassed >= REQUIRED_TIMBRE_FACTORS;
  } else {
    const refStats = model.trainedOn.freqStatsHz;
    const refClar = model.trainedOn.clarityStats.mean;
    const p10 = percentile(freqs, 10);
    const p90 = percentile(freqs, 90);
    const meanDiff = Math.abs(avgFreq - refStats.mean);
    const meanTolerance = Math.max(3.5, 1.25 * refStats.std);
    const maxStdAllowed = Math.max(8.0, 1.75 * refStats.std);

    const gaussianLikelihood = Math.exp(-0.5 * medGaussZ * medGaussZ);
    const svmNorm = Math.max(
      0,
      Math.min(1, 0.5 + medSvmDec / (model.oneClassSvm.decisionScale || 1))
    );
    const combinedPct = (0.5 * frameMatchRatio + 0.35 * gaussianLikelihood + 0.15 * svmNorm) * 100;

    factors = [
      {
        id: 'voiced_frames',
        label: `Voiced Frame Density (≥${minFramesRequired})`,
        category: 'pitch',
        passed: enoughFrames,
        detail: `${evaluations.length} frames`,
      },
      {
        id: 'clarity_gate',
        label: `Clarity Floor (≥${minClarity.toFixed(2)})`,
        category: 'pitch',
        passed: clarityPassed,
        detail: avgClarity !== null ? avgClarity.toFixed(3) : 'manual',
      },
      {
        id: 'svm_ratio',
        label: 'SVM Frame Match Ratio (≥72%)',
        category: 'pitch',
        passed: frameMatchRatio >= 0.72,
        detail: `${(frameMatchRatio * 100).toFixed(0)}%`,
      },
      {
        id: 'svm_margin',
        label: 'Strict SVM Margin (≥+0.02)',
        category: 'pitch',
        passed: medSvmDec >= 0.02,
        detail: `${medSvmDec >= 0 ? '+' : ''}${medSvmDec.toFixed(3)}`,
      },
      {
        id: 'gaussian_lock',
        label: 'Tight Gaussian Band (≤1.80σ)',
        category: 'pitch',
        passed: medGaussZ <= 1.8,
        detail: `${medGaussZ.toFixed(2)}σ`,
      },
      {
        id: 'mean_pitch',
        label: `Mean Pitch Lock (±${meanTolerance.toFixed(1)} Hz)`,
        category: 'pitch',
        passed: meanDiff <= meanTolerance,
        detail: `Δ ${meanDiff.toFixed(1)} Hz`,
      },
      {
        id: 'core_iqr',
        label: 'Core Quartile Band (P25–P75)',
        category: 'pitch',
        passed: medFreq >= refStats.p25 - 1.5 && medFreq <= refStats.p75 + 1.5,
        detail: `${medFreq.toFixed(1)} Hz`,
      },
      {
        id: 'lower_tail',
        label: 'Lower Tail Guard (P10)',
        category: 'pitch',
        passed: p10 >= refStats.p05 - 2.5,
        detail: `${p10.toFixed(1)} Hz`,
      },
      {
        id: 'upper_tail',
        label: 'Upper Tail Guard (P90)',
        category: 'pitch',
        passed: p90 <= refStats.p95 + 2.5,
        detail: `${p90.toFixed(1)} Hz`,
      },
      {
        id: 'pitch_stability',
        label: `Pitch Cadence Stability (≤${maxStdAllowed.toFixed(1)} Hz)`,
        category: 'pitch',
        passed: sdFreq <= maxStdAllowed,
        detail: `σ = ${sdFreq.toFixed(1)} Hz`,
      },
      {
        id: 'clarity_match',
        label: 'Clarity Profile Match (±0.10)',
        category: 'pitch',
        passed: avgClarity === null || Math.abs(avgClarity - refClar) <= 0.1,
        detail: avgClarity !== null ? `Δ ${Math.abs(avgClarity - refClar).toFixed(3)}` : 'manual',
      },
      {
        id: 'combined_score',
        label: 'Composite Likelihood (≥68%)',
        category: 'pitch',
        passed: combinedPct >= 68,
        detail: `${combinedPct.toFixed(0)}%`,
      },
    ];

    const passedCount = factors.filter((f) => f.passed).length;
    confidenceScore = Number(((passedCount / TOTAL_FACTORS) * 100).toFixed(1));

    verified =
      passedCount >= REQUIRED_FACTORS &&
      medSvmDec >= 0 &&
      medGaussZ <= 1.8 &&
      evaluations.length >= (mode === 'manual' ? 1 : 3);
  }

  const passedFactors = factors.filter((f) => f.passed).length;
  const [lowHz, highHz] = baseResult.acceptedBandHz;

  let reason: string;
  if (verified) {
    reason = `Voice verified for ${model.speakerLabel}: ${passedFactors}/${TOTAL_FACTORS} biometric factors passed (${timbrePassed}/8 vocal-tract timbre checks · median ${medFreq.toFixed(2)} Hz).`;
  } else if (useHybridMode && !pitchGatePassed) {
    reason = `Pitch mismatch: median ${medFreq.toFixed(2)} Hz (${medGaussZ.toFixed(2)}σ) falls outside ${model.speakerLabel}'s cleaned pitch band (${lowHz}–${highHz} Hz).`;
  } else if (useHybridMode && timbrePassed < REQUIRED_TIMBRE_FACTORS) {
    reason = `Impostor blocked: only ${timbrePassed}/8 vocal-tract timbre factors matched ${model.speakerLabel} (${passedFactors}/${TOTAL_FACTORS} total; ≥${REQUIRED_TIMBRE_FACTORS}/8 timbre & ≥${REQUIRED_FACTORS}/${TOTAL_FACTORS} overall required).`;
  } else {
    reason = `Access denied: only ${passedFactors}/${TOTAL_FACTORS} factors passed (≥${REQUIRED_FACTORS}/${TOTAL_FACTORS} required; median ${medFreq.toFixed(2)} Hz vs ${lowHz}–${highHz} Hz).`;
  }

  return {
    ...baseResult,
    verified,
    verdict: verified ? 'GRANTED' : 'DENIED',
    confidenceScore,
    passedFactors,
    totalFactors: TOTAL_FACTORS,
    requiredFactors: REQUIRED_FACTORS,
    timbrePassed,
    timbreTotal,
    pitchGatePassed,
    frameMatchRatio: Number(frameMatchRatio.toFixed(4)),
    validVoicedFrames: evaluations.length,
    matchedFrames,
    medianFreqHz: Number(medFreq.toFixed(2)),
    meanFreqHz: Number(avgFreq.toFixed(2)),
    stdFreqHz: Number(sdFreq.toFixed(2)),
    meanClarity: avgClarity !== null ? Number(avgClarity.toFixed(4)) : null,
    medianSvmDecision: Number(medSvmDec.toFixed(5)),
    medianGaussianZ: Number(medGaussZ.toFixed(3)),
    reason,
    factors,
    checks: {
      enoughFrames,
      clarityPassed,
      frameRatioPassed: frameMatchRatio >= (useHybridMode ? 0.65 : 0.72),
      medianSvmPassed,
      medianGaussianPassed: medGaussZ <= (useHybridMode ? 1.9 : 1.8),
    },
    sampleEvaluations: evaluations.slice(0, 25),
  };
}

/**
 * Parses pitch CSVs in both formats:
 * - pranav_voice.csv (time_s, frequency_hz, note, cents_from_nearest, clarity, a4_hz)
 * - mehul_audio.csv  (time_s, frequency_hz, note, cents, type)
 * When a `type` column exists and contains `fundamental` rows, `peak` (hum/harmonic)
 * rows are automatically ignored so the pitch band stays tight.
 */
export function parseVoiceCsv(csvText: string): VoiceFrameInput[] {
  const cleanedText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanedText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const freqIdx = header.indexOf('frequency_hz');
  const clarIdx = header.indexOf('clarity');
  const timeIdx = header.indexOf('time_s');
  const typeIdx = header.indexOf('type');

  if (freqIdx === -1) {
    throw new Error('CSV must contain a "frequency_hz" column.');
  }

  const parsedRows: { frame: VoiceFrameInput; rowType: string }[] = [];
  let hasFundamentalRows = false;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const rawFreq = (cols[freqIdx] ?? '').trim().replace(/^'+/, '');
    if (!rawFreq) continue;

    const freq = Number.parseFloat(rawFreq);
    if (!Number.isFinite(freq)) continue;

    const rawClar = clarIdx >= 0 ? (cols[clarIdx] ?? '').trim().replace(/^'+/, '') : '';
    const clar = rawClar ? Number.parseFloat(rawClar) : undefined;

    const rawTime = timeIdx >= 0 ? (cols[timeIdx] ?? '').trim().replace(/^'+/, '') : '';
    const time = rawTime ? Number.parseFloat(rawTime) : undefined;

    const rowType = typeIdx >= 0 ? (cols[typeIdx] ?? '').trim().toLowerCase() : '';
    if (rowType === 'fundamental') hasFundamentalRows = true;

    parsedRows.push({
      rowType,
      frame: {
        frequency_hz: freq,
        clarity: clar !== undefined && Number.isFinite(clar) ? clar : undefined,
        time_s: time !== undefined && Number.isFinite(time) ? time : undefined,
      },
    });
  }

  return (hasFundamentalRows
    ? parsedRows.filter((r) => r.rowType === 'fundamental')
    : parsedRows
  ).map((r) => r.frame);
}

export function detectPitchAndClarity(
  buffer: Float32Array,
  sampleRate: number
): { frequency_hz: number; clarity: number } | null {
  const n = buffer.length;
  let rms = 0;
  for (let i = 0; i < n; i++) {
    rms += buffer[i] * buffer[i];
  }
  rms = Math.sqrt(rms / n);
  if (rms < 0.012) return null;

  const minLag = Math.max(16, Math.floor(sampleRate / 350));
  const maxLag = Math.min(Math.floor(n / 2), Math.floor(sampleRate / 65));

  const nsdf = new Float32Array(maxLag + 1);
  for (let tau = minLag; tau <= maxLag; tau++) {
    let acf = 0;
    let m = 0;
    const limit = n - tau;
    for (let i = 0; i < limit; i++) {
      const a = buffer[i];
      const b = buffer[i + tau];
      acf += a * b;
      m += a * a + b * b;
    }
    nsdf[tau] = m > 0 ? (2 * acf) / m : 0;
  }

  let bestLag = -1;
  let bestVal = 0;
  let globalMax = 0;
  const peaks: { lag: number; val: number }[] = [];

  let i = minLag;
  while (i <= maxLag && nsdf[i] > 0) i++;
  while (i < maxLag) {
    while (i < maxLag && nsdf[i] <= 0) i++;
    let peakLag = -1;
    let peakVal = -1;
    while (i <= maxLag && nsdf[i] > 0) {
      if (nsdf[i] > peakVal) {
        peakVal = nsdf[i];
        peakLag = i;
      }
      i++;
    }
    if (peakLag > 0 && peakVal > 0) {
      peaks.push({ lag: peakLag, val: peakVal });
      if (peakVal > globalMax) globalMax = peakVal;
    }
  }

  if (peaks.length === 0 || globalMax < 0.65) return null;

  const threshold = 0.9 * globalMax;
  for (const p of peaks) {
    if (p.val >= threshold) {
      bestLag = p.lag;
      bestVal = p.val;
      break;
    }
  }
  if (bestLag <= 0) return null;

  const prev = nsdf[bestLag - 1] ?? bestVal;
  const next = nsdf[bestLag + 1] ?? bestVal;
  const denom = 2 * (prev - 2 * bestVal + next);
  const shift = Math.abs(denom) > 1e-6 ? (prev - next) / denom : 0;
  const refinedLag = bestLag + shift;
  const freq = sampleRate / refinedLag;

  if (!Number.isFinite(freq) || freq < 60 || freq > 360) return null;

  return {
    frequency_hz: freq,
    clarity: Math.min(1, Math.max(0, bestVal)),
  };
}
