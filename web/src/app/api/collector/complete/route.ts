import { NextResponse } from 'next/server';
import { verifyCollectorToken } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { appendCustodyLog } from '@/lib/custody';

export async function POST(request: Request) {
  const auth = await verifyCollectorToken(request.headers.get('authorization'));
  if (!auth) return NextResponse.json({ error: 'Invalid collector token.' }, { status: 401 });

  try {
    const { totalFiles, totalBytes, skippedFiles } = await request.json();

    await supabaseAdmin
      .from('cases')
      .update({ status: 'TRANSFERRED_TO_COURT' })
      .eq('id', auth.caseId);

    await appendCustodyLog({
      caseId: auth.caseId,
      actorName: 'CrimeScene-EXE',
      actorRole: 'collector',
      action: 'SEIZURE_COMPLETE_ROUTED_TO_COURT',
      details: {
        totalFiles,
        totalBytes,
        skippedFiles,
        delivery: 'Direct encrypted vault transfer (zero human intermediaries)',
      },
    });

    return NextResponse.json({ status: 'TRANSFERRED_TO_COURT' });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to finalize transfer';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
