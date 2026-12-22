import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { appendCustodyLog } from '@/lib/custody';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await params;

  const { data: file } = await supabaseAdmin
    .from('evidence_files')
    .select('*')
    .eq('case_id', id)
    .limit(1)
    .maybeSingle();

  if (!file) {
    return NextResponse.json({ error: 'Upload at least one file first.' }, { status: 400 });
  }

  const { data: blob, error: dlErr } = await supabaseAdmin.storage
    .from('evidence-vault')
    .download(file.storage_path);

  if (dlErr || !blob) {
    return NextResponse.json({ error: 'Could not read file from storage.' }, { status: 500 });
  }

  // Flip 1 single byte in the encrypted blob to simulate a malicious insider attack
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length > 0) {
    bytes[0] = bytes[0] ^ 0xff;
  }

  const { error: upErr } = await supabaseAdmin.storage
    .from('evidence-vault')
    .upload(file.storage_path, bytes, {
      upsert: true,
      contentType: 'application/octet-stream',
    });

  if (upErr) {
    return NextResponse.json({ error: upErr.message }, { status: 500 });
  }

  await appendCustodyLog({
    caseId: id,
    actorName: 'DEMO_SIMULATOR',
    actorRole: 'attacker',
    action: 'SIMULATED_1_BYTE_STORAGE_CORRUPTION',
    details: { target_file: file.file_name },
  });

  return NextResponse.json({
    ok: true,
    corruptedFile: file.file_name,
    message: '1 byte flipped in storage. Run Integrity Audit to detect it!',
  });
}
