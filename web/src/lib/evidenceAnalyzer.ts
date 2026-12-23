export type EvidenceFlag = 'EVIDENCE' | 'NOT_EVIDENCE';

export interface EvidenceAnalysis {
  summary: string;
  evidenceFlag: EvidenceFlag;
  engine: 'gemini' | 'offline';
}

const HIGH_SEVERITY_PATTERNS: { label: string; regex: RegExp }[] = [
  { label: 'credentials/secrets', regex: /\b(password|passwd|secret[\s_-]?key|api[\s_-]?key|private[\s_-]?key|otp|cvv|pin\s*[:=])\b/i },
  { label: 'financial fraud/bribery', regex: /\b(bribe|kickback|launder|shell\s+company|offshore|hawala|embezzle|forged|fake\s+invoice|black\s+money)\b/i },
  { label: 'threats/extortion', regex: /\b(blackmail|extort|ransom|threaten|kill|murder|weapon|explosive|kidnap|destroy\s+evidence|cover\s+up|delete\s+all\s+logs)\b/i },
  { label: 'cyber intrusion', regex: /\b(exploit|backdoor|keylogger|trojan|malware|phishing|sql\s*injection|unauthorized\s+access|data\s+breach|exfiltrat|ddos)\b/i },
];

const MEDIUM_SEVERITY_PATTERNS: { label: string; regex: RegExp }[] = [
  { label: 'bank/transfer records', regex: /\b(account\s*(no|number|#)|ifsc|swift|iban|utr|wire\s+transfer|upi|neft|rtgs|crypto|bitcoin|usdt|wallet\s+address)\b/i },
  { label: 'financial amounts', regex: /(\₹|rs\.?|inr|usd|\$)\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*\s*(lakhs?|crores?)\b/i },
  { label: 'access/network logs', regex: /\b(\d{1,3}(?:\.\d{1,3}){3}|failed\s+login|root\s+access|sudo|ssh|admin\s+panel|token|bearer)\b/i },
  { label: 'legal/investigation terms', regex: /\b(confidential|classified|suspect|victim|conspiracy|contract|agreement|invoice|receipt|ledger|witness|fake|fraud|scam|illegal|stolen)\b/i },
];

function cleanOneLine(text: string, maxLen = 155): string {
  const collapsed = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 3).trimEnd()}...`;
}

function runOfflineAnalyzer(
  fileName: string,
  extractedText: string,
  caseTitle?: string,
  caseDescription?: string
): EvidenceAnalysis {
  const highHits: string[] = [];
  const medHits: string[] = [];

  for (const p of HIGH_SEVERITY_PATTERNS) {
    if (p.regex.test(extractedText)) highHits.push(p.label);
  }
  for (const p of MEDIUM_SEVERITY_PATTERNS) {
    if (p.regex.test(extractedText)) medHits.push(p.label);
  }

  // Also check overlap with meaningful keywords from the case title/description
  const caseContext = `${caseTitle || ''} ${caseDescription || ''}`.toLowerCase();
  const caseKeywords = Array.from(
    new Set(
      caseContext
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 5 && !['case', 'evidence', 'seized', 'device', 'report', 'files', 'investigation'].includes(w))
    )
  );
  const lowerText = extractedText.toLowerCase();
  const caseMatches = caseKeywords.filter((kw) => lowerText.includes(kw));

  const isEvidence =
    highHits.length >= 1 ||
    medHits.length >= 2 ||
    (medHits.length >= 1 && caseMatches.length >= 1) ||
    caseMatches.length >= 2;

  const lines = extractedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4);

  const preview = cleanOneLine(lines.slice(0, 2).join(' — ') || extractedText, 105);
  const ext = fileName.includes('.') ? fileName.split('.').pop()?.toUpperCase() : 'DOC';

  let summary: string;
  if (isEvidence) {
    const tags = [...highHits, ...medHits].slice(0, 2).join(' & ');
    summary = tags
      ? cleanOneLine(`${ext} contains ${tags}: "${preview}"`)
      : cleanOneLine(`${ext} matches case context: "${preview}"`);
  } else {
    summary = cleanOneLine(`${ext} document with routine content: "${preview}"`);
  }

  return {
    summary,
    evidenceFlag: isEvidence ? 'EVIDENCE' : 'NOT_EVIDENCE',
    engine: 'offline',
  };
}

async function runGeminiAnalyzer(
  apiKey: string,
  fileName: string,
  extractedText: string,
  caseTitle?: string,
  caseDescription?: string
): Promise<EvidenceAnalysis | null> {
  const prompt = [
    'You are a digital forensics triage assistant reviewing a seized document.',
    `Case Title: ${caseTitle || 'Digital Evidence Investigation'}`,
    caseDescription ? `Case Context: ${caseDescription}` : '',
    `File Name: ${fileName}`,
    '',
    'Analyze the document text below and respond ONLY with a JSON object matching this exact schema:',
    '{"summary": "<1 concise sentence under 140 chars describing what is inside>", "evidence_flag": "EVIDENCE" | "NOT_EVIDENCE"}',
    '',
    'Rules:',
    '- Mark "EVIDENCE" if the document contains financial transfers/ledgers, credentials/passwords, threats/extortion, suspicious communications, system/access logs, contracts/invoices, forged items, illegal activity, or facts relevant to the case.',
    '- Mark "NOT_EVIDENCE" if it is clearly benign/unrelated (personal notes, recipes, blank templates, study notes, generic manuals).',
    '- Summary must be strictly 1 line with no markdown or line breaks.',
    '',
    '--- DOCUMENT TEXT ---',
    extractedText.slice(0, 3500),
  ]
    .filter(Boolean)
    .join('\n');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 200,
            responseMimeType: 'application/json',
          },
        }),
      }
    );

    if (!res.ok) return null;
    const data = await res.json();
    const rawText: string =
      data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) return null;

    const cleanedJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleanedJson) as {
      summary?: string;
      evidence_flag?: string;
    };

    if (!parsed.summary || typeof parsed.summary !== 'string') return null;

    const flag: EvidenceFlag =
      String(parsed.evidence_flag).toUpperCase() === 'EVIDENCE'
        ? 'EVIDENCE'
        : 'NOT_EVIDENCE';

    return {
      summary: cleanOneLine(parsed.summary, 155),
      evidenceFlag: flag,
      engine: 'gemini',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function analyzeEvidenceText(params: {
  fileName: string;
  extractedText: string;
  caseTitle?: string;
  caseDescription?: string;
}): Promise<EvidenceAnalysis> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    const geminiResult = await runGeminiAnalyzer(
      apiKey,
      params.fileName,
      params.extractedText,
      params.caseTitle,
      params.caseDescription
    );
    if (geminiResult) return geminiResult;
  }

  return runOfflineAnalyzer(
    params.fileName,
    params.extractedText,
    params.caseTitle,
    params.caseDescription
  );
}
