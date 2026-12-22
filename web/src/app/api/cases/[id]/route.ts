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

  const { data: caseRow, error: caseErr } = await supabaseAdmin
    .from('cases')
    .select('*')
    .eq('id', id)
    .single();

  if (caseErr || !caseRow) {
    return NextResponse.json({ error: 'Case not found.' }, { status: 404 });
  }

  const [{ data: files }, { data: shards }, { data: logs }] = await Promise.all([
    supabaseAdmin
      .from('evidence_files')
      .select('*')
      .eq('case_id', id)
      .order('uploaded_at', { ascending: false }),
    supabaseAdmin
      .from('case_shards')
      .select('id, role, submitted_for_unlock, submitted_at')
      .eq('case_id', id),
    supabaseAdmin
      .from('custody_logs')
      .select('*')
      .eq('case_id', id)
      .order('created_at', { ascending: false }),
  ]);

  return NextResponse.json({
    case: caseRow,
    files: files || [],
    shards: shards || [],
    logs: logs || [],
  });
}
