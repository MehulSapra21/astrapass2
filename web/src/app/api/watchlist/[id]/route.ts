import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await params;

  const { data: existing, error: fetchErr } = await supabaseAdmin
    .from('watchlist_persons')
    .select('id, photo_storage_path')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) {
    return NextResponse.json({ error: fetchErr.message }, { status: 500 });
  }
  if (!existing) {
    return NextResponse.json({ error: 'Person not found.' }, { status: 404 });
  }

  if (existing.photo_storage_path) {
    await supabaseAdmin.storage
      .from('evidence-vault')
      .remove([existing.photo_storage_path]);
  }

  const { error: delErr } = await supabaseAdmin
    .from('watchlist_persons')
    .delete()
    .eq('id', id);

  if (delErr) {
    return NextResponse.json({ error: delErr.message }, { status: 500 });
  }

  return NextResponse.json({ deleted: true });
}
