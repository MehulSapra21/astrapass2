import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { generateCaseMasterKey, appendCustodyLog } from '@/lib/custody';

export async function GET() {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { data: cases, error } = await supabaseAdmin
    .from('cases')
    .select(`
      *,
      evidence_files (id, file_size, tamper_verified),
      case_shards (role, submitted_for_unlock, submitted_at)
    `)
    .order('created_at', { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ cases });
}

export async function POST(request: Request) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { title, description } = await request.json();
    if (!title?.trim()) {
      return NextResponse.json({ error: 'Case title is required.' }, { status: 400 });
    }

    const randSuffix = crypto.randomInt(1000, 9999);
    const caseCode = `CASE-2026-${randSuffix}`;
    const pairingCode = String(crypto.randomInt(100000, 999999));

    const { masterKeyHash, shards } = generateCaseMasterKey();

    const { data: newCase, error: caseErr } = await supabaseAdmin
      .from('cases')
      .insert({
        case_code: caseCode,
        pairing_code: pairingCode,
        title: title.trim(),
        description: description?.trim() || '',
        status: 'OPEN',
        master_key_hash: masterKeyHash,
        created_by: user.id,
      })
      .select()
      .single();

    if (caseErr) throw caseErr;

    const { error: shardErr } = await supabaseAdmin.from('case_shards').insert([
      { case_id: newCase.id, role: 'officer', shard_value: shards.officer },
      { case_id: newCase.id, role: 'cyber', shard_value: shards.cyber },
      { case_id: newCase.id, role: 'court', shard_value: shards.court },
    ]);

    if (shardErr) throw shardErr;

    await appendCustodyLog({
      caseId: newCase.id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'CASE_CREATED_AND_SHARDS_DISTRIBUTED',
      details: {
        case_code: caseCode,
        shamir_threshold: '2-of-3 (Officer, Cyber Lab, Court)',
      },
    });

    return NextResponse.json({ case: newCase }, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to create case';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
