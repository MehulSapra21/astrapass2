import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { appendCustodyLog, reconstructMasterKey, sha256Hex } from '@/lib/custody';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await params;

  const { data: caseRow } = await supabaseAdmin
    .from('cases')
    .select('*')
    .eq('id', id)
    .single();

  if (!caseRow) {
    return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  }

  // Mark the logged-in authority's role shard as submitted
  const { error: updateErr } = await supabaseAdmin
    .from('case_shards')
    .update({
      submitted_for_unlock: true,
      submitted_by: user.id,
      submitted_at: new Date().toISOString(),
    })
    .eq('case_id', id)
    .eq('role', user.role);

  if (updateErr) {
    return NextResponse.json({ error: updateErr.message }, { status: 500 });
  }

  await appendCustodyLog({
    caseId: id,
    actorName: user.full_name,
    actorRole: user.role,
    action: 'SHAMIR_SHARD_AUTHORIZED',
    details: { role_shard: user.role },
  });

  // Check if at least 2 shards have been submitted
  const { data: submittedShards } = await supabaseAdmin
    .from('case_shards')
    .select('shard_value, role')
    .eq('case_id', id)
    .eq('submitted_for_unlock', true);

  let unlocked = false;

  if (submittedShards && submittedShards.length >= 2) {
    const reconstructedHex = reconstructMasterKey(
      submittedShards.slice(0, 2).map((s) => s.shard_value)
    );
    const hashCheck = sha256Hex(reconstructedHex);

    if (hashCheck !== caseRow.master_key_hash) {
      return NextResponse.json(
        { error: 'Cryptographic key reconstruction mismatch!' },
        { status: 500 }
      );
    }

    if (caseRow.status !== 'TAMPER_ALERT') {
      await supabaseAdmin
        .from('cases')
        .update({ status: 'UNLOCKED_IN_COURT' })
        .eq('id', id);
    }

    await appendCustodyLog({
      caseId: id,
      actorName: 'AstraPass Cryptographic Quorum',
      actorRole: 'system',
      action: 'CASE_UNLOCKED_2_OF_3_SHARDS_VERIFIED',
      details: {
        contributing_roles: submittedShards.map((s) => s.role),
        master_key_hash_verified: true,
      },
    });

    unlocked = true;
  }

  return NextResponse.json({
    ok: true,
    submittedCount: submittedShards?.length || 1,
    unlocked,
  });
}
