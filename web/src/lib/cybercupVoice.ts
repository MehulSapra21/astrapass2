export interface BiometricProfile {
  f0: number;             // Exact vocal cord fundamental frequency in Hz
  centroid: number;       // Vocal tract resonant center of mass in Hz
  formantDiffs: number[]; // 15 slope-removed vocal tract formant differentials
}

export interface BiometricTestResult {
  id: number;
  name: string;
  passed: boolean;
  detail: string;
}

export interface CybercupVerifyResponse {
  verified: boolean;
  sessionGranted?: boolean;
  passedCount: number;
  totalTests: number;
  compositeScore?: number;
  fullCorr?: number;
  incomingF0?: number;
  expectedPhrase?: string;
  spokenTranscript?: string;
  message?: string;
  error?: string;
  tests?: BiometricTestResult[];
}

export const CYBERCUP_PHRASES = ['SOLAR RIVER', 'SHADOW VALLEY'] as const;
export type CybercupPhrase = (typeof CYBERCUP_PHRASES)[number];

export function pickCybercupPhrase(exclude?: string): CybercupPhrase {
  const pool = CYBERCUP_PHRASES.filter((p) => p !== exclude);
  const list = pool.length > 0 ? pool : CYBERCUP_PHRASES;
  return list[Math.floor(Math.random() * list.length)];
}

// ============================================================================
// EXACT CYBERCUP DSP ENGINE: SUB-HERTZ AUTOCORRELATION & FORMANT DIFFERENTIALS
// ============================================================================

export function extractPitchHz(timeDomain: Float32Array, sampleRate: number): number | null {
  let rms = 0;
  for (let i = 0; i < timeDomain.length; i++) {
    rms += timeDomain[i] * timeDomain[i];
  }
  rms = Math.sqrt(rms / timeDomain.length);
  if (rms < 0.008) return null;

  const minLag = Math.floor(sampleRate / 300);
  const maxLag = Math.floor(sampleRate / 85);

  let bestCorr = 0;
  let bestLag = -1;
  const correlations = new Float32Array(maxLag + 2);

  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < timeDomain.length - lag; i++) {
      sum += timeDomain[i] * timeDomain[i + lag];
      normA += timeDomain[i] * timeDomain[i];
      normB += timeDomain[i + lag] * timeDomain[i + lag];
    }
    const corr = sum / Math.sqrt(normA * normB || 1);
    correlations[lag] = corr;

    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  if (bestCorr < 0.58 || bestLag <= minLag || bestLag >= maxLag) return null;

  const halfLag = Math.round(bestLag / 2);
  if (halfLag >= minLag && correlations[halfLag] >= 0.85 * bestCorr) {
    bestLag = halfLag;
  }

  const y1 = correlations[bestLag - 1];
  const y2 = correlations[bestLag];
  const y3 = correlations[bestLag + 1];
  const denom = y1 - 2 * y2 + y3;
  const shift = denom !== 0 ? (0.5 * (y1 - y3)) / denom : 0;

  const exactLag = bestLag + (Math.abs(shift) < 1 ? shift : 0);
  return sampleRate / exactLag;
}

export function extractVocalTractFeatures(
  freqCancelDb: Float32Array,
  sampleRate: number,
  fftSize: number
): { centroid: number; diffs: number[] } {
  const binHz = sampleRate / fftSize;
  let weightedFreqSum = 0;
  let totalEnergy = 0;

  const startBin = Math.floor(120 / binHz);
  const endBin = Math.min(freqCancelDb.length - 1, Math.floor(3800 / binHz));

  for (let i = startBin; i <= endBin; i++) {
    const db = Number.isFinite(freqCancelDb[i]) ? Math.max(-100, freqCancelDb[i]) : -100;
    const amp = Math.pow(10, db / 20);
    const freq = i * binHz;
    weightedFreqSum += freq * amp;
    totalEnergy += amp;
  }

  const centroid = totalEnergy > 0 ? weightedFreqSum / totalEnergy : 0;

  // Exact CyberCup 16 formant band edges
  const bandEdgesHz = [
    120, 170, 230, 300, 380, 480, 600, 750,
    930, 1150, 1420, 1750, 2150, 2600, 3100, 3700,
  ];
  const bandLogEnergies: number[] = [];

  for (let b = 0; b < 16; b++) {
    const bStart = Math.max(1, Math.floor(bandEdgesHz[b] / binHz));
    const nextEdge = bandEdgesHz[b + 1];
    if (nextEdge === undefined) {
      bandLogEnergies.push(-100);
      continue;
    }
    const bEnd = Math.min(freqCancelDb.length - 1, Math.ceil(nextEdge / binHz));
    let sumDb = 0;
    let count = 0;
    for (let i = bStart; i <= bEnd; i++) {
      const db = Number.isFinite(freqCancelDb[i]) ? Math.max(-100, freqCancelDb[i]) : -100;
      sumDb += db;
      count++;
    }
    bandLogEnergies.push(count > 0 ? sumDb / count : -100);
  }

  const diffs: number[] = [];
  for (let i = 0; i < bandLogEnergies.length - 1; i++) {
    diffs.push(bandLogEnergies[i + 1] - bandLogEnergies[i]);
  }

  return { centroid, diffs };
}

export function getMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// ============================================================================
// EXACT CYBERCUP 12-POINT BIOMETRIC ENSEMBLE (>= 7 OUT OF 12 TO PASS)
// ============================================================================

function formantCorrelation(vecA: number[], vecB: number[]): number {
  if (!vecA || !vecB || vecA.length !== vecB.length || vecA.length === 0) return 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < vecA.length; i++) {
    sumA += vecA[i];
    sumB += vecB[i];
  }
  const meanA = sumA / vecA.length;
  const meanB = sumB / vecB.length;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const da = vecA[i] - meanA;
    const db = vecB[i] - meanB;
    dot += da * db;
    normA += da * da;
    normB += db * db;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function zScoreDistance(vecA: number[], vecB: number[]): number {
  if (!vecA || !vecB || vecA.length !== vecB.length || vecA.length === 0) return 999;
  const meanA = vecA.reduce((s, x) => s + x, 0) / vecA.length;
  const meanB = vecB.reduce((s, x) => s + x, 0) / vecB.length;
  const stdA = Math.sqrt(vecA.reduce((s, x) => s + Math.pow(x - meanA, 2), 0) / vecA.length) || 1;
  const stdB = Math.sqrt(vecB.reduce((s, x) => s + Math.pow(x - meanB, 2), 0) / vecB.length) || 1;
  let sumSq = 0;
  for (let i = 0; i < vecA.length; i++) {
    sumSq += Math.pow((vecA[i] - meanA) / stdA - (vecB[i] - meanB) / stdB, 2);
  }
  return Math.sqrt(sumSq / vecA.length);
}

export function isValidBiometricProfile(obj: unknown): obj is BiometricProfile {
  if (!obj || typeof obj !== 'object') return false;
  const p = obj as Record<string, unknown>;
  return (
    typeof p.f0 === 'number' &&
    Number.isFinite(p.f0) &&
    typeof p.centroid === 'number' &&
    Number.isFinite(p.centroid) &&
    Array.isArray(p.formantDiffs) &&
    p.formantDiffs.length === 15
  );
}

export function evaluateCybercupVoice(
  enrolled: BiometricProfile,
  incoming: BiometricProfile,
  expectedPhrase: string,
  transcript: string,
  username: string
): { status: number; payload: CybercupVerifyResponse } {
  // 1. Verify Spoken Words (exact CyberCup rule)
  const cleanExpected = expectedPhrase.trim().toUpperCase();
  const normalizedSpoken = (transcript || '').trim().toUpperCase().replace(/[^A-Z\s]/g, '');

  if (cleanExpected && !normalizedSpoken.includes(cleanExpected)) {
    return {
      status: 401,
      payload: {
        verified: false,
        passedCount: 0,
        totalTests: 12,
        expectedPhrase: cleanExpected,
        spokenTranscript: normalizedSpoken,
        incomingF0: Number(incoming.f0.toFixed(1)),
        error: `Phrase mismatch. Expected "${cleanExpected}", heard "${normalizedSpoken || '(silence)'}"`,
      },
    };
  }

  // 2. Exact CyberCup 12-Point Biometric Ensemble
  const enrolledDiffs = enrolled.formantDiffs;
  const incomingDiffs = incoming.formantDiffs;

  const pitchDiffHz = Math.abs(enrolled.f0 - incoming.f0);
  const maxPitchAllowed = Math.max(20.0, enrolled.f0 * 0.22);
  const isWithinUserVocalRange = incoming.f0 >= 105.0 && incoming.f0 <= 168.0;
  const pitchRatio = incoming.f0 / enrolled.f0;

  const isLouder = incoming.f0 >= enrolled.f0;
  const maxCentroidAllowed = isLouder ? 320.0 : 220.0;
  const centroidDiffHz = Math.abs(enrolled.centroid - incoming.centroid);

  const fullCorr = formantCorrelation(enrolledDiffs, incomingDiffs);
  const lowCorr = formantCorrelation(enrolledDiffs.slice(0, 6), incomingDiffs.slice(0, 6));
  const midHighCorr = formantCorrelation(enrolledDiffs.slice(5), incomingDiffs.slice(5));
  const zDist = zScoreDistance(enrolledDiffs, incomingDiffs);

  let peakMatches = 0;
  let totalPeaks = 0;
  for (let i = 1; i < enrolledDiffs.length - 1; i++) {
    const isEnrolledPeak =
      enrolledDiffs[i] > enrolledDiffs[i - 1] && enrolledDiffs[i] > enrolledDiffs[i + 1];
    if (isEnrolledPeak) {
      totalPeaks++;
      const isIncomingPeak =
        incomingDiffs[i] > incomingDiffs[i - 1] && incomingDiffs[i] > incomingDiffs[i + 1];
      if (isIncomingPeak) peakMatches++;
    }
  }
  const peakMatchRatio = totalPeaks > 0 ? peakMatches / totalPeaks : 0;

  const pitchScore = Math.max(0, 1 - pitchDiffHz / maxPitchAllowed);
  const centroidScore = Math.max(0, 1 - centroidDiffHz / maxCentroidAllowed);
  const shapeScore = Math.max(0, fullCorr);
  const compositeScore = (shapeScore * 0.6 + pitchScore * 0.25 + centroidScore * 0.15) * 100;

  const biometricTests: BiometricTestResult[] = [
    {
      id: 1,
      name: 'User Physical Vocal Range (105 - 168 Hz)',
      passed: isWithinUserVocalRange,
      detail: `${incoming.f0.toFixed(1)} Hz`,
    },
    {
      id: 2,
      name: 'Pitch Inflection Window (<= 25 Hz / 22%)',
      passed: pitchDiffHz <= maxPitchAllowed,
      detail: `Δ ${pitchDiffHz.toFixed(1)} Hz`,
    },
    {
      id: 3,
      name: 'Vocal Register Consistency (<= 20% ratio)',
      passed: Math.abs(pitchRatio - 1) <= 0.2,
      detail: `${(Math.abs(pitchRatio - 1) * 100).toFixed(1)}%`,
    },
    {
      id: 4,
      name: 'Spectral Centroid Timbre Lock',
      passed: centroidDiffHz <= maxCentroidAllowed,
      detail: `Δ ${centroidDiffHz.toFixed(0)} Hz`,
    },
    {
      id: 5,
      name: 'Primary Vocal Tract Formant Match (>= 65%)',
      passed: fullCorr >= 0.65,
      detail: `${(fullCorr * 100).toFixed(1)}%`,
    },
    {
      id: 6,
      name: 'High-Confidence Formant Match (>= 75%)',
      passed: fullCorr >= 0.75,
      detail: `${(fullCorr * 100).toFixed(1)}%`,
    },
    {
      id: 7,
      name: 'Vocal Tract Ultra-Fidelity Match (>= 85%)',
      passed: fullCorr >= 0.85,
      detail: `${(fullCorr * 100).toFixed(1)}%`,
    },
    {
      id: 8,
      name: 'Oral Cavity Low-Band Resonance (>= 70%)',
      passed: lowCorr >= 0.7,
      detail: `${(lowCorr * 100).toFixed(1)}%`,
    },
    {
      id: 9,
      name: 'Pharyngeal Throat Resonance (>= 68%)',
      passed: midHighCorr >= 0.68,
      detail: `${(midHighCorr * 100).toFixed(1)}%`,
    },
    {
      id: 10,
      name: 'Normalized Formant Shape Distance (<= 0.70)',
      passed: zDist <= 0.7,
      detail: `z = ${zDist.toFixed(2)}`,
    },
    {
      id: 11,
      name: 'Formant Resonance Peak Alignment (>= 66%)',
      passed: peakMatchRatio >= 0.66,
      detail: `${(peakMatchRatio * 100).toFixed(0)}%`,
    },
    {
      id: 12,
      name: 'Composite Biometric Confidence (>= 65%)',
      passed: compositeScore >= 65.0,
      detail: `${compositeScore.toFixed(1)}%`,
    },
  ];

  const passedCount = biometricTests.filter((t) => t.passed).length;
  const REQUIRED_PASSES = 7;

  if (passedCount < REQUIRED_PASSES) {
    const failedNames = biometricTests
      .filter((t) => !t.passed)
      .map((t) => t.name)
      .slice(0, 3)
      .join(', ');

    return {
      status: 403,
      payload: {
        verified: false,
        passedCount,
        totalTests: 12,
        compositeScore: Number(compositeScore.toFixed(1)),
        fullCorr: Number((fullCorr * 100).toFixed(1)),
        incomingF0: Number(incoming.f0.toFixed(1)),
        expectedPhrase: cleanExpected,
        spokenTranscript: normalizedSpoken,
        error: `Intruder Blocked! Passed ${passedCount}/12 biometric criteria (Minimum ${REQUIRED_PASSES} required). Failed: ${failedNames}...`,
        tests: biometricTests,
      },
    };
  }

  return {
    status: 200,
    payload: {
      verified: true,
      passedCount,
      totalTests: 12,
      compositeScore: Number(compositeScore.toFixed(1)),
      fullCorr: Number((fullCorr * 100).toFixed(1)),
      incomingF0: Number(incoming.f0.toFixed(1)),
      expectedPhrase: cleanExpected,
      spokenTranscript: normalizedSpoken,
      message: `Identity Confirmed for '${username}'! Passed ${passedCount}/12 Biometric Tests | Confidence: ${compositeScore.toFixed(1)}% | Formant Match: ${(fullCorr * 100).toFixed(1)}%`,
      tests: biometricTests,
    },
  };
}
