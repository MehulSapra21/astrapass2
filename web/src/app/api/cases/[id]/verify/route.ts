import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { appendCustodyLog, sha256Hex } from '@/lib/custody';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await params;

  const { data: files } = await supabaseAdmin
    .from('evidence_files')
    .select('*')
    .eq('case_id', id);

  if (!files || files.length === 0) {
    return NextResponse.json({ error: 'No evidence files uploaded yet.' }, { status: 400 });
  }

  let tamperedCount = 0;
  const tamperedFiles: string[] = [];

  for (const file of files) {
    const { data: blob, error } = await supabaseAdmin.storage
      .from('evidence-vault')
      .download(file.storage_path);

    if (error || !blob) {
      tamperedCount++;
      tamperedFiles.push(file.file_name);
      await supabaseAdmin
        .from('evidence_files')
        .update({ tamper_verified: false })
        .eq('id', file.id);
      continue;
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    const currentHash = sha256Hex(buffer);
    const isIntact = currentHash === file.sha256_ciphertext;

    if (!isIntact) {
      tamperedCount++;
      tamperedFiles.push(file.file_name);
    }

    await supabaseAdmin
      .from('evidence_files')
      .update({ tamper_verified: isIntact })
      .eq('id', file.id);
  }

  if (tamperedCount > 0) {
    await supabaseAdmin
      .from('cases')
      .update({ status: 'TAMPER_ALERT' })
      .eq('id', id);

    await appendCustodyLog({
      caseId: id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'TAMPER_DETECTED_DURING_INTEGRITY_AUDIT',
      details: { tamperedCount, tamperedFiles },
    });
  } else {
    await appendCustodyLog({
      caseId: id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'CRYPTOGRAPHIC_INTEGRITY_AUDIT_PASSED',
      details: { verifiedFiles: files.length },
    });
  }

  return NextResponse.json({
    totalChecked: files.length,
    tamperedCount,
    tamperedFiles,
    intact: tamperedCount === 0,
  });
}
