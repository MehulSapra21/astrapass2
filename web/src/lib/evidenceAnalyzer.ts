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
}

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const GEMINI_MODEL = 'gemini-3.5-flash-lite';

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

  // Image-only or scanned PDF fallback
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
  };
}

async function runGeminiAnalyzer(params: {
  apiKey: string;
  fileName: string;
  extractedText?: string | null;
  extractedImages: ExtractedImageInput[];
  caseTitle?: string;
  caseDescription?: string;
}): Promise<{ analysis: EvidenceAnalysis | null; reason: string }> {
  const { apiKey, fileName, extractedText, extractedImages, caseTitle, caseDescription } = params;
  const text = (extractedText || '').trim();
  const hasImages = extractedImages.length > 0;

  const contentNote =
    text && hasImages
      ? `This file contains BOTH extracted text AND ${extractedImages.length} embedded image(s). Inspect both carefully.`
      : hasImages
      ? `Inspect the ${extractedImages.length} attached image(s) visually, including reading any text, receipts, screenshots, chats, IDs, or objects shown.`
      : 'Inspect the extracted document text below.';

  const prompt = [
    'You are a digital forensics triage assistant reviewing a seized file.',
    `Case Title: ${caseTitle || 'Digital Evidence Investigation'}`,
    caseDescription ? `Case Context: ${caseDescription}` : '',
    `File Name: ${fileName}`,
    contentNote,
    '',
    'Respond ONLY with a JSON object matching this exact schema:',
    '{"summary": "<1 concise sentence under 145 chars describing what is visible or written inside>", "evidence_flag": "EVIDENCE" | "NOT_EVIDENCE"}',
    '',
    'Rules:',
    '- Mark "EVIDENCE" if the text OR any image contains financial transfers/invoices/ledgers, bank/UPI screenshots, chat logs, credentials/passwords, ID documents, threats/extortion, weapons/contraband, suspicious logs, contracts, forged items, or anything relevant to the case.',
    '- Mark "NOT_EVIDENCE" if it is clearly benign/unrelated (memes, scenery/wallpapers, casual unrelated photos, blank templates, generic notes).',
    '- Summary must be strictly 1 line with no markdown or line breaks.',
    text ? `\n--- EXTRACTED TEXT ---\n${text.slice(0, 3500)}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const parts: Array<
    { text: string } | { inline_data: { mime_type: string; data: string } }
  > = [{ text: prompt }];

  for (const img of extractedImages.slice(0, 3)) {
    if (ALLOWED_IMAGE_MIMES.has(img.mimeType) && img.dataBase64) {
      parts.push({
        inline_data: {
          mime_type: img.mimeType,
          data: img.dataBase64,
        },
      });
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 220,
            responseMimeType: 'application/json',
          },
        }),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      console.error('Gemini API error:', res.status, errText);
      return {
        analysis: null,
        reason: `HTTP ${res.status}: ${errText.slice(0, 140)}`,
      };
    }

    const data = await res.json();
    const rawText: string = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) {
      const finish = data?.candidates?.[0]?.finishReason || 'none';
      const block = data?.promptFeedback?.blockReason || 'none';
      console.error('Gemini empty response:', JSON.stringify(data).slice(0, 500));
      return {
        analysis: null,
        reason: `Empty text (finish=${finish}, block=${block})`,
      };
    }

    const cleanedJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleanedJson) as {
      summary?: string;
      evidence_flag?: string;
    };

    if (!parsed.summary || typeof parsed.summary !== 'string') {
      return {
        analysis: null,
        reason: `Bad JSON: ${rawText.slice(0, 120)}`,
      };
    }

    const flag: EvidenceFlag =
      String(parsed.evidence_flag).toUpperCase() === 'EVIDENCE'
        ? 'EVIDENCE'
        : 'NOT_EVIDENCE';

    return {
      analysis: {
        summary: cleanOneLine(parsed.summary, 155),
        evidenceFlag: flag,
        engine: hasImages ? 'gemini-vision' : 'gemini-text',
      },
      reason: 'ok',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('Gemini fetch failed:', err);
    return { analysis: null, reason: `Error: ${msg}` };
  } finally {
    clearTimeout(timeout);
  }
}

export async function analyzeEvidenceContent(params: {
  fileName: string;
  extractedText?: string | null;
  extractedImages?: ExtractedImageInput[];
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
