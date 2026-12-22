import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { appendCustodyLog, reconstructMasterKey, sha256Hex } from '@/lib/custody';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; fileId: string }> }
) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id, fileId } = await params;

  const { data: shards } = await supabaseAdmin
    .from('case_shards')
    .select('shard_value')
    .eq('case_id', id)
    .eq('submitted_for_unlock', true);

  if (!shards || shards.length < 2) {
    return NextResponse.json(
      { error: 'Vault locked. At least 2 of 3 authority Shamir shards are required.' },
      { status: 403 }
    );
  }

  const { data: file } = await supabaseAdmin
    .from('evidence_files')
    .select('*')
    .eq('id', fileId)
    .eq('case_id', id)
    .single();

  if (!file) {
    return NextResponse.json({ error: 'Evidence file not found.' }, { status: 404 });
  }

  const { data: blob, error: dlErr } = await supabaseAdmin.storage
    .from('evidence-vault')
    .download(file.storage_path);

  if (dlErr || !blob) {
    return NextResponse.json({ error: 'Failed to fetch encrypted evidence.' }, { status: 500 });
  }

  const ciphertext = Buffer.from(await blob.arrayBuffer());

  // 1. Verify ciphertext SHA-256 before decrypting
  if (sha256Hex(ciphertext) !== file.sha256_ciphertext) {
    await supabaseAdmin
      .from('evidence_files')
      .update({ tamper_verified: false })
      .eq('id', file.id);
    await supabaseAdmin
      .from('cases')
      .update({ status: 'TAMPER_ALERT' })
      .eq('id', id);
    return NextResponse.json(
      { error: 'TAMPER ALERT: Ciphertext hash mismatch! Decryption aborted.' },
      { status: 409 }
    );
  }

  // 2. Reconstruct 256-bit AES key from 2 Shamir shards & decrypt with AES-256-GCM
  try {
    const keyHex = reconstructMasterKey(shards.slice(0, 2).map((s) => s.shard_value));
    const keyBuf = Buffer.from(keyHex, 'hex');
    const ivBuf = Buffer.from(file.iv_hex, 'hex');
    const authTagBuf = Buffer.from(file.auth_tag_hex, 'hex');

    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, ivBuf);
    decipher.setAuthTag(authTagBuf);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

    // 3. Verify plaintext SHA-256 matches crime-scene fingerprint
    if (sha256Hex(plaintext) !== file.sha256_plaintext) {
      return NextResponse.json(
        { error: 'TAMPER ALERT: Plaintext hash mismatch after decryption!' },
        { status: 409 }
      );
    }

    await appendCustodyLog({
      caseId: id,
      actorName: user.full_name,
      actorRole: user.role,
      action: 'EVIDENCE_DECRYPTED_AND_ACCESSED',
      details: { file_name: file.file_name, sha256_verified: true },
    });

    return new NextResponse(new Uint8Array(plaintext), {
      headers: {
        'Content-Type': file.mime_type || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${file.file_name}"`,
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'AES-256-GCM authentication tag failed—evidence may be corrupted.' },
      { status: 409 }
    );
  }
}
