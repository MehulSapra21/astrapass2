import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await params;

  const { data: person } = await supabaseAdmin
    .from('watchlist_persons')
    .select('photo_storage_path, photo_mime_type')
    .eq('id', id)
    .maybeSingle();

  if (!person?.photo_storage_path) {
    return NextResponse.json({ error: 'Photo not found.' }, { status: 404 });
  }

  const { data: blob, error } = await supabaseAdmin.storage
    .from('evidence-vault')
    .download(person.photo_storage_path);

  if (error || !blob) {
    return NextResponse.json({ error: 'Failed to load photo.' }, { status: 404 });
  }

  const buf = Buffer.from(await blob.arrayBuffer());
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': person.photo_mime_type || 'image/jpeg',
      'Cache-Control': 'private, max-age=3600',
    },
  });
}
