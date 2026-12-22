import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { verifyCollectorToken } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export async function POST(request: Request) {
  const auth = await verifyCollectorToken(request.headers.get('authorization'));
  if (!auth) return NextResponse.json({ error: 'Invalid collector token.' }, { status: 401 });

  try {
    const { fileName } = await request.json();
    const safeName = String(fileName || 'evidence.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
    const uniqueId = crypto.randomBytes(6).toString('hex');
    const storagePath = `${auth.caseCode}/${uniqueId}_${safeName}.enc`;

    const { data, error } = await supabaseAdmin.storage
      .from('evidence-vault')
      .createSignedUploadUrl(storagePath);

    if (error) throw error;

    return NextResponse.json({
      signedUrl: data.signedUrl,
      storagePath,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to create upload URL';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
