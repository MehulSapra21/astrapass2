import { NextResponse } from 'next/server';
import { verifyCollectorToken } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { appendCustodyLog } from '@/lib/custody';
import {
  analyzeEvidenceContent,
  type ExtractedImageInput,
} from '@/lib/evidenceAnalyzer';

export async function POST(request: Request) {
  const auth = await verifyCollectorToken(request.headers.get('authorization'));
  if (!auth) return NextResponse.json({ error: 'Invalid collector token.' }, { status: 401 });

  try {
    const body = await request.json();

    let aiSummary: string | null = null;
    let evidenceFlag: 'EVIDENCE' | 'NOT_EVIDENCE' | null = null;
    let analysisEngine: string | null = null;

    const extractedText =
      typeof body.extractedText === 'string' ? body.extractedText.trim() : '';

    const extractedImages: ExtractedImageInput[] = Array.isArray(body.extractedImages)
      ? (body.extractedImages as ExtractedImageInput[])
          .filter(
            (img) =>
              img &&
              typeof img.mimeType === 'string' &&
              typeof img.dataBase64 === 'string' &&
              img.dataBase64.length > 0 &&
              img.dataBase64.length <= 1_500_000
          )
          .slice(0, 3)
      : [];

    if (extractedText.length >= 15 || extractedImages.length > 0) {
      const { data: caseRow } = await supabaseAdmin
        .from('cases')
        .select('title, description')
        .eq('id', auth.caseId)
        .maybeSingle();

      const analysis = await analyzeEvidenceContent({
        fileName: String(body.fileName || 'file'),
        extractedText: extractedText.length >= 15 ? extractedText : null,
        extractedImages,
        caseTitle: caseRow?.title || undefined,
        caseDescription: caseRow?.description || undefined,
      });

      aiSummary = analysis.summary;
      evidenceFlag = analysis.evidenceFlag;
      analysisEngine = analysis.engine;
    }

    const { data: fileRow, error } = await supabaseAdmin
      .from('evidence_files')
      .insert({
        case_id: auth.caseId,
        original_path: body.originalPath,
        file_name: body.fileName,
        file_size: body.fileSize,
        mime_type: body.mimeType || 'application/octet-stream',
        sha256_plaintext: body.sha256Plaintext,
        sha256_ciphertext: body.sha256Ciphertext,
        iv_hex: body.ivHex,
        auth_tag_hex: body.authTagHex,
        storage_path: body.storagePath,
        flagged_reason: body.flaggedReason || 'FULL_DRIVE_CAPTURE',
        tamper_verified: true,
        ai_summary: aiSummary,
        evidence_flag: evidenceFlag,
      })
      .select()
      .single();

    if (error) throw error;

    await appendCustodyLog({
      caseId: auth.caseId,
      actorName: 'Forensic-Collector-EXE',
      actorRole: 'collector',
      action: 'EVIDENCE_SEALED_AND_UPLOADED',
      details: {
        file_name: body.fileName,
        original_path: body.originalPath,
        file_size: body.fileSize,
        sha256_plaintext: body.sha256Plaintext,
        flagged_reason: body.flaggedReason,
        evidence_flag: evidenceFlag,
        analysis_engine: analysisEngine,
        images_analyzed: extractedImages.length,
      },
    });

    return NextResponse.json({ file: fileRow }, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to register evidence';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
