import type { WatchlistCandidate, WatchlistMatch } from './watchlist';

export type EvidenceFlag = 'EVIDENCE' | 'NOT_EVIDENCE';

export interface ExtractedImageInput {
  mimeType: string;
  dataBase64: string;
  source?: string;
  width?: number;
  height?: number;
}

export interface EvidenceAnalysis {
  summary: string;
  evidenceFlag: EvidenceFlag;
  engine: 'gemini-vision' | 'gemini-text' | 'offline';
  watchlistMatches: WatchlistMatch[];
}

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const WATCHLIST_BATCH_SIZE = 6;
const MIN_MATCH_CONFIDENCE = 60;

const HIGH_SEVERITY_PATTERNS: { label: string; regex: RegExp }[] = [
  {
    label: 'credentials/secrets',
    regex: /\b(password|passwd|secret[\s_-]?key|api[\s_-]?key|private[\s_-]?key|otp|cvv|pin\s*[:=])\b/i,
  },
  {
    label: 'financial fraud/bribery',
    regex: /\b(bribe|kickback|launder|shell\s+company|offshore|hawala|embezzle|forged|fake\s+invoice|black\s+money)\b/i,
  },
  {
    label: 'threats/extortion',
    regex: /\b(blackmail|extort|ransom|threaten|kill|murder|weapon|explosive|kidnap|destroy\s+evidence|cover\s+up|delete\s+all\s+logs)\b/i,
  },
  {
    label: 'cyber intrusion',
    regex: /\b(exploit|backdoor|keylogger|trojan|malware|phishing|sql\s*injection|unauthorized\s+access|data\s+breach|exfiltrat|ddos)\b/i,
  },
];

const MEDIUM_SEVERITY_PATTERNS: { label: string; regex: RegExp }[] = [
  {
    label: 'bank/transfer records',
    regex: /\b(account\s*(no|number|#)|ifsc|swift|iban|utr|wire\s+transfer|upi|neft|rtgs|crypto|bitcoin|usdt|wallet\s+address)\b/i,
  },
  {
    label: 'financial amounts',
    regex: /(\₹|rs\.?|inr|usd|\$)\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*\s*(lakhs?|crores?)\b/i,
  },
  {
    label: 'access/network logs',
    regex: /\b(\d{1,3}(?:\.\d{1,3}){3}|failed\s+login|root\s+access|sudo|ssh|admin\s+panel|token|bearer)\b/i,
  },
  {
    label: 'legal/investigation terms',
    regex: /\b(confidential|classified|suspect|victim|conspiracy|contract|agreement|invoice|receipt|ledger|witness|fake|fraud|scam|illegal|stolen)\b/i,
  },
];

const IMAGE_FILENAME_EVIDENCE_REGEX =
  /(invoice|receipt|bank|transfer|upi|utr|whatsapp|chat|screenshot|passport|aadhaar|aadhar|pan|license|id[_-]?card|cctv|weapon|gun|knife|drug|fraud|fake|forged|contract|ledger|statement|evidence|suspect|password|secret|confidential|threat|ransom)/i;

function cleanOneLine(text: string, maxLen = 155): string {
  const collapsed = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 3).trimEnd()}...`;
}

function extractResponseText(data: unknown): string {
  const parts = (
    data as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    }
  )?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return '';

  const nonThought = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('')
    .trim();

  if (nonThought) return nonThought;
  return typeof parts[0]?.text === 'string' ? parts[0].text.trim() : '';
}

async function postGeminiJson(
  apiKey: string,
  parts: Array<{ text: string } | { inline_data: { mime_type: string; data: string } }>,
  maxOutputTokens: number
): Promise<{ ok: true; rawText: string } | { ok: false; reason: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        console.error(`Gemini API error (attempt ${attempt + 1}):`, res.status, errText);
        // Retry once on transient high-demand 503
        if (res.status === 503 && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        return {
          ok: false,
          reason: `HTTP ${res.status}: ${errText.slice(0, 140)}`,
        };
      }

      const data = await res.json();
      const rawText = extractResponseText(data);
      if (!rawText) {
        const typed = data as {
          candidates?: Array<{ finishReason?: string }>;
          promptFeedback?: { blockReason?: string };
        };
        const finish = typed?.candidates?.[0]?.finishReason || 'none';
        const block = typed?.promptFeedback?.blockReason || 'none';
        console.error('Gemini empty response:', JSON.stringify(data).slice(0, 500));
        return {
          ok: false,
          reason: `Empty text (finish=${finish}, block=${block})`,
        };
      }

      return { ok: true, rawText };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Gemini fetch failed:', err);
      return { ok: false, reason: `Error: ${msg}` };
    } finally {
      clearTimeout(timeout);
    }
  }

  return { ok: false, reason: 'HTTP 503: Temporary high demand' };
}

function normalizeMatchedPeople(
  rawMatches: unknown,
  candidateMap: Map<string, WatchlistCandidate>
): WatchlistMatch[] {
  if (!Array.isArray(rawMatches)) return [];

  const deduped = new Map<string, WatchlistMatch>();
  for (const entry of rawMatches) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as { id?: unknown; confidence?: unknown; reason?: unknown };
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const candidate = candidateMap.get(id);
    if (!candidate) continue;

    const confNum = Number(item.confidence);
    const confidence = Number.isFinite(confNum)
      ? Math.max(0, Math.min(100, Math.round(confNum)))
      : 0;
    if (confidence < MIN_MATCH_CONFIDENCE) continue;

    const existing = deduped.get(id);
    if (!existing || confidence > existing.confidence) {
      deduped.set(id, {
        personId: candidate.id,
        fullName: candidate.full_name,
        alias: candidate.alias,
        category: candidate.category,
        idNumber: candidate.id_number,
        phone: candidate.phone,
        address: candidate.address,
        notes: candidate.notes,
        confidence,
        reason: cleanOneLine(
          typeof item.reason === 'string' && item.reason.trim()
            ? item.reason
            : 'Visual facial similarity detected.',
          120
        ),
        photoUrl: `/api/watchlist/${candidate.id}/photo`,
      });
    }
  }

  return Array.from(deduped.values()).sort((a, b) => b.confidence - a.confidence);
}

function runOfflineAnalyzer(params: {
  fileName: string;
  extractedText?: string | null;
  extractedImages: ExtractedImageInput[];
  caseTitle?: string;
  caseDescription?: string;
  fallbackReason?: string;
}): EvidenceAnalysis {
  const {
    fileName,
    extractedText,
    extractedImages,
    caseTitle,
    caseDescription,
    fallbackReason,
  } = params;
  const text = (extractedText || '').trim();
  const ext = fileName.includes('.') ? fileName.split('.').pop()?.toUpperCase() || 'FILE' : 'FILE';
  const imgCount = extractedImages.length;

  if (text.length < 15 && imgCount > 0) {
    const first = extractedImages[0];
    const dims = first.width && first.height ? ` (${first.width}x${first.height})` : '';
    const isEmbedded = first.source && !first.source.startsWith('image:');
    const filenameSuspicious = IMAGE_FILENAME_EVIDENCE_REGEX.test(fileName);

    const descriptor = isEmbedded
      ? `${ext} containing ${imgCount} embedded/scanned image${imgCount > 1 ? 's' : ''}`
      : `${ext} image${dims}`;

    const reasonNote = fallbackReason || 'GEMINI_API_KEY is missing';
    return {
      summary: cleanOneLine(
        filenameSuspicious
          ? `${descriptor} flagged by filename pattern (AI skipped: ${reasonNote}).`
          : `${descriptor} archived for inspection (AI skipped: ${reasonNote}).`,
        240
      ),
      evidenceFlag: filenameSuspicious ? 'EVIDENCE' : 'NOT_EVIDENCE',
      engine: 'offline',
      watchlistMatches: [],
    };
  }

  const highHits: string[] = [];
  const medHits: string[] = [];

  for (const p of HIGH_SEVERITY_PATTERNS) {
    if (p.regex.test(text)) highHits.push(p.label);
  }
  for (const p of MEDIUM_SEVERITY_PATTERNS) {
    if (p.regex.test(text)) medHits.push(p.label);
  }

  const caseContext = `${caseTitle || ''} ${caseDescription || ''}`.toLowerCase();
  const caseKeywords = Array.from(
    new Set(
      caseContext
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(
          (w) =>
            w.length >= 5 &&
            !['case', 'evidence', 'seized', 'device', 'report', 'files', 'investigation'].includes(w)
        )
    )
  );
  const lowerText = text.toLowerCase();
  const caseMatches = caseKeywords.filter((kw) => lowerText.includes(kw));

  const isEvidence =
    highHits.length >= 1 ||
    medHits.length >= 2 ||
    (medHits.length >= 1 && caseMatches.length >= 1) ||
    caseMatches.length >= 2;

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4);

  const preview = cleanOneLine(lines.slice(0, 2).join(' — ') || text, 95);
  const imgSuffix = imgCount > 0 ? ` (+${imgCount} embedded img)` : '';

  let summary: string;
  if (isEvidence) {
    const tags = [...highHits, ...medHits].slice(0, 2).join(' & ');
    summary = tags
      ? cleanOneLine(`${ext}${imgSuffix} contains ${tags}: "${preview}"`)
      : cleanOneLine(`${ext}${imgSuffix} matches case context: "${preview}"`);
  } else {
    summary = cleanOneLine(`${ext}${imgSuffix} with routine content: "${preview}"`);
  }

  return {
    summary,
    evidenceFlag: isEvidence ? 'EVIDENCE' : 'NOT_EVIDENCE',
    engine: 'offline',
    watchlistMatches: [],
  };
}

function appendLabeledImages(
  parts: Array<{ text: string } | { inline_data: { mime_type: string; data: string } }>,
  seizedImages: ExtractedImageInput[],
  watchlistBatch: WatchlistCandidate[]
) {
  seizedImages.slice(0, 3).forEach((img, idx) => {
    if (ALLOWED_IMAGE_MIMES.has(img.mimeType) && img.dataBase64) {
      parts.push({ text: `[SEIZED_IMAGE_${idx + 1}]` });
      parts.push({
        inline_data: {
          mime_type: img.mimeType,
          data: img.dataBase64,
        },
      });
    }
  });

  for (const person of watchlistBatch) {
    if (ALLOWED_IMAGE_MIMES.has(person.photoMimeType) && person.photoBase64) {
      parts.push({
        text: `[WATCHLIST_REFERENCE id="${person.id}" name="${person.full_name}" category="${person.category}"]`,
      });
      parts.push({
        inline_data: {
          mime_type: person.photoMimeType,
          data: person.photoBase64,
        },
      });
    }
  }
}

async function runGeminiAnalyzer(params: {
  apiKey: string;
  fileName: string;
  extractedText?: string | null;
  extractedImages: ExtractedImageInput[];
  watchlistCandidates: WatchlistCandidate[];
  caseTitle?: string;
  caseDescription?: string;
}): Promise<{ analysis: EvidenceAnalysis | null; reason: string }> {
  const {
    apiKey,
    fileName,
    extractedText,
    extractedImages,
    watchlistCandidates,
    caseTitle,
    caseDescription,
  } = params;

  const text = (extractedText || '').trim();
  const hasImages = extractedImages.length > 0;
  const checkWatchlist = hasImages && watchlistCandidates.length > 0;
  const candidateMap = new Map(watchlistCandidates.map((c) => [c.id, c]));

  const firstBatch = checkWatchlist ? watchlistCandidates.slice(0, WATCHLIST_BATCH_SIZE) : [];
  const extraBatches: WatchlistCandidate[][] = [];
  if (checkWatchlist && watchlistCandidates.length > WATCHLIST_BATCH_SIZE) {
    for (let i = WATCHLIST_BATCH_SIZE; i < watchlistCandidates.length; i += WATCHLIST_BATCH_SIZE) {
      extraBatches.push(watchlistCandidates.slice(i, i + WATCHLIST_BATCH_SIZE));
    }
  }

  const contentNote =
    text && hasImages
      ? `This file contains BOTH extracted text AND ${extractedImages.length} embedded image(s). Inspect both carefully.`
      : hasImages
      ? `Inspect the ${extractedImages.length} SEIZED_IMAGE attachment(s) visually, including reading any text, receipts, screenshots, chats, IDs, faces, or objects shown.`
      : 'Inspect the extracted document text below.';

  const watchlistInstructions = checkWatchlist
    ? [
        '',
        'WATCHLIST FACE CHECK:',
        'Compare every visible human face in the SEIZED_IMAGE attachment(s) against every labeled WATCHLIST_REFERENCE photo.',
        'Include a person in "matched_people" ONLY if facial features clearly look like the same individual (confidence >= 60). Ignore generic resemblance or blurry background silhouettes.',
        'If there is no match, return "matched_people": [].',
        `Schema: {"summary": "<1 concise sentence under 145 chars>", "evidence_flag": "EVIDENCE" | "NOT_EVIDENCE", "matched_people": [{"id": "<exact WATCHLIST_REFERENCE id>", "confidence": 0-100, "reason": "<brief visual comparison note>"}]}`,
      ]
    : [
        '',
        'Respond ONLY with a JSON object matching this exact schema:',
        '{"summary": "<1 concise sentence under 145 chars describing what is visible or written inside>", "evidence_flag": "EVIDENCE" | "NOT_EVIDENCE"}',
      ];

  const prompt = [
    'You are a digital forensics triage assistant reviewing a seized file.',
    `Case Title: ${caseTitle || 'Digital Evidence Investigation'}`,
    caseDescription ? `Case Context: ${caseDescription}` : '',
    `File Name: ${fileName}`,
    contentNote,
    ...watchlistInstructions,
    '',
    'Rules:',
    '- Mark "EVIDENCE" if the text OR any image contains financial transfers/invoices/ledgers, bank/UPI screenshots, chat logs, credentials/passwords, ID documents, threats/extortion, weapons/contraband, suspicious logs, contracts, forged items, any matched watchlist person, or anything relevant to the case.',
    '- Mark "NOT_EVIDENCE" if it is clearly benign/unrelated (memes, scenery/wallpapers, casual unrelated photos, blank templates, generic notes) and no watchlist person matches.',
    '- Summary must be strictly 1 line with no markdown or line breaks.',
    text ? `\n--- EXTRACTED TEXT ---\n${text.slice(0, 3500)}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const parts: Array<{ text: string } | { inline_data: { mime_type: string; data: string } }> = [
    { text: prompt },
  ];
  if (hasImages) {
    appendLabeledImages(parts, extractedImages, firstBatch);
  }

  const primaryRes = await postGeminiJson(apiKey, parts, checkWatchlist ? 450 : 250);
  if (!primaryRes.ok) {
    return { analysis: null, reason: primaryRes.reason };
  }

  let parsed: {
    summary?: string;
    evidence_flag?: string;
    matched_people?: unknown;
  };
  try {
    const cleanedJson = primaryRes.rawText
      .replace(/^```json\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    parsed = JSON.parse(cleanedJson);
  } catch {
    return { analysis: null, reason: `Bad JSON: ${primaryRes.rawText.slice(0, 120)}` };
  }

  if (!parsed.summary || typeof parsed.summary !== 'string') {
    return { analysis: null, reason: `Bad JSON: ${primaryRes.rawText.slice(0, 120)}` };
  }

  const combinedRawMatches: unknown[] = Array.isArray(parsed.matched_people)
    ? [...parsed.matched_people]
    : [];

  // Check additional watchlist batches if more than WATCHLIST_BATCH_SIZE people exist
  for (const batch of extraBatches) {
    const batchPrompt = [
      'Compare every visible human face in the SEIZED_IMAGE attachment(s) against every labeled WATCHLIST_REFERENCE photo.',
      'Respond ONLY with JSON: {"matched_people": [{"id": "<exact WATCHLIST_REFERENCE id>", "confidence": 0-100, "reason": "<brief visual comparison note>"}]}',
      'Return an empty array if nobody clearly matches (confidence >= 60).',
    ].join('\n');
    const batchParts: Array<
      { text: string } | { inline_data: { mime_type: string; data: string } }
    > = [{ text: batchPrompt }];
    appendLabeledImages(batchParts, extractedImages, batch);

    const batchRes = await postGeminiJson(apiKey, batchParts, 300);
    if (!batchRes.ok) continue;
    try {
      const cleaned = batchRes.rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const batchParsed = JSON.parse(cleaned) as { matched_people?: unknown };
      if (Array.isArray(batchParsed.matched_people)) {
        combinedRawMatches.push(...batchParsed.matched_people);
      }
    } catch {
      continue;
    }
  }

  const watchlistMatches = checkWatchlist
    ? normalizeMatchedPeople(combinedRawMatches, candidateMap)
    : [];

  const flag: EvidenceFlag =
    watchlistMatches.length > 0 ||
    String(parsed.evidence_flag).toUpperCase() === 'EVIDENCE'
      ? 'EVIDENCE'
      : 'NOT_EVIDENCE';

  return {
    analysis: {
      summary: cleanOneLine(parsed.summary, 155),
      evidenceFlag: flag,
      engine: hasImages ? 'gemini-vision' : 'gemini-text',
      watchlistMatches,
    },
    reason: 'ok',
  };
}

export async function analyzeEvidenceContent(params: {
  fileName: string;
  extractedText?: string | null;
  extractedImages?: ExtractedImageInput[];
  watchlistCandidates?: WatchlistCandidate[];
  caseTitle?: string;
  caseDescription?: string;
}): Promise<EvidenceAnalysis> {
  const cleanImages = (params.extractedImages || [])
    .filter(
      (img) =>
        img &&
        typeof img.dataBase64 === 'string' &&
        img.dataBase64.length > 0 &&
        img.dataBase64.length <= 1_500_000 &&
        ALLOWED_IMAGE_MIMES.has(img.mimeType)
    )
    .slice(0, 3);

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  let fallbackReason = 'GEMINI_API_KEY is empty or missing on server';

  if (apiKey) {
    const result = await runGeminiAnalyzer({
      apiKey,
      fileName: params.fileName,
      extractedText: params.extractedText,
      extractedImages: cleanImages,
      watchlistCandidates: params.watchlistCandidates || [],
      caseTitle: params.caseTitle,
      caseDescription: params.caseDescription,
    });
    if (result.analysis) return result.analysis;
    fallbackReason = result.reason;
  }

  return runOfflineAnalyzer({
    fileName: params.fileName,
    extractedText: params.extractedText,
    extractedImages: cleanImages,
    caseTitle: params.caseTitle,
    caseDescription: params.caseDescription,
    fallbackReason,
  });
}
