import { NextResponse } from 'next/server';
import { verifyCollectorToken } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { appendCustodyLog } from '@/lib/custody';
import {
  analyzeEvidenceContent,
  type ExtractedImageInput,
} from '@/lib/evidenceAnalyzer';
import type { WatchlistCandidate, WatchlistMatch } from '@/lib/watchlist';

async function loadWatchlistCandidates(): Promise<WatchlistCandidate[]> {
  try {
    const { data: rows, error } = await supabaseAdmin
      .from('watchlist_persons')
      .select(
        'id, full_name, alias, category, id_number, phone, address, notes, photo_storage_path, photo_mime_type'
      )
      .order('created_at', { ascending: false })
      .limit(12);

    if (error || !rows || rows.length === 0) return [];

    const loaded = await Promise.all(
      rows.map(async (row) => {
        try {
          const { data: blob, error: dlErr } = await supabaseAdmin.storage
            .from('evidence-vault')
            .download(row.photo_storage_path);
          if (dlErr || !blob) return null;

          const buf = Buffer.from(await blob.arrayBuffer());
          return {
            id: row.id as string,
            full_name: row.full_name as string,
            alias: (row.alias as string | null) ?? null,
            category: (row.category as string) || 'Suspect',
            id_number: (row.id_number as string | null) ?? null,
            phone: (row.phone as string | null) ?? null,
            address: (row.address as string | null) ?? null,
            notes: (row.notes as string | null) ?? null,
            photoMimeType: (row.photo_mime_type as string) || 'image/jpeg',
            photoBase64: buf.toString('base64'),
          } satisfies WatchlistCandidate;
        } catch {
          return null;
        }
      })
    );

    return loaded.filter((c): c is WatchlistCandidate => c !== null);
  } catch {
    return [];
  }
}

export async function POST(request: Request) {
  const auth = await verifyCollectorToken(request.headers.get('authorization'));
  if (!auth) return NextResponse.json({ error: 'Invalid collector token.' }, { status: 401 });

  try {
    const body = await request.json();

    let aiSummary: string | null = null;
    let evidenceFlag: 'EVIDENCE' | 'NOT_EVIDENCE' | null = null;
    let analysisEngine: string | null = null;
    let watchlistMatches: WatchlistMatch[] = [];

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
      const [{ data: caseRow }, watchlistCandidates] = await Promise.all([
        supabaseAdmin
          .from('cases')
          .select('title, description')
          .eq('id', auth.caseId)
          .maybeSingle(),
        extractedImages.length > 0 ? loadWatchlistCandidates() : Promise.resolve([]),
      ]);

      const analysis = await analyzeEvidenceContent({
        fileName: String(body.fileName || 'file'),
        extractedText: extractedText.length >= 15 ? extractedText : null,
        extractedImages,
        watchlistCandidates,
        caseTitle: caseRow?.title || undefined,
        caseDescription: caseRow?.description || undefined,
      });

      aiSummary = analysis.summary;
      evidenceFlag = analysis.evidenceFlag;
      analysisEngine = analysis.engine;
      watchlistMatches = analysis.watchlistMatches;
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
        watchlist_matches: watchlistMatches.length > 0 ? watchlistMatches : null,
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
        watchlist_match_count: watchlistMatches.length,
      },
    });

    if (watchlistMatches.length > 0) {
      await appendCustodyLog({
        caseId: auth.caseId,
        actorName: 'AstraPass-Vision-Triage',
        actorRole: 'system',
        action: 'WATCHLIST_PERSON_MATCHED',
        details: {
          file_name: body.fileName,
          matches: watchlistMatches.map((m) => ({
            person_id: m.personId,
            full_name: m.fullName,
            category: m.category,
            confidence: m.confidence,
          })),
        },
      });
    }

    return NextResponse.json({ file: fileRow }, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to register evidence';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
