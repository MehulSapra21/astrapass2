import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { createCollectorToken } from '@/lib/auth';
import { appendCustodyLog, reconstructMasterKey } from '@/lib/custody';

export async function POST(request: Request) {
  try {
    const { pairingCode, machineName, driveTarget } = await request.json();
    if (!pairingCode) {
      return NextResponse.json({ error: 'Pairing code is required.' }, { status: 400 });
    }

    const { data: caseRow } = await supabaseAdmin
      .from('cases')
      .select('*')
      .eq('pairing_code', String(pairingCode).trim())
      .maybeSingle();

    if (!caseRow) {
      return NextResponse.json({ error: 'Invalid pairing code.' }, { status: 404 });
    }

    if (caseRow.status !== 'OPEN' && caseRow.status !== 'SEIZING') {
      return NextResponse.json(
        { error: `Case is already sealed (${caseRow.status}). Cannot attach collector.` },
        { status: 403 }
      );
    }

    // Reconstruct ephemeral encryption key in memory for the crime-scene collector
    const { data: shards } = await supabaseAdmin
      .from('case_shards')
      .select('shard_value')
      .eq('case_id', caseRow.id)
      .limit(2);

    if (!shards || shards.length < 2) {
      return NextResponse.json({ error: 'Case cryptographic shards missing.' }, { status: 500 });
    }

    const encryptionKeyHex = reconstructMasterKey(shards.map((s) => s.shard_value));
    const uploadToken = await createCollectorToken(caseRow.id, caseRow.case_code);

    await supabaseAdmin
      .from('cases')
      .update({ status: 'SEIZING' })
      .eq('id', caseRow.id);

    await appendCustodyLog({
      caseId: caseRow.id,
      actorName: `CrimeScene-EXE (${machineName || 'Unknown Host'})`,
      actorRole: 'collector',
      action: 'COLLECTOR_PAIRED_AT_CRIME_SCENE',
      details: { machineName, driveTarget },
    });

    return NextResponse.json({
      caseId: caseRow.id,
      caseCode: caseRow.case_code,
      title: caseRow.title,
      encryptionKeyHex,
      uploadToken,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Pairing failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
