import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { WATCHLIST_CATEGORIES } from '@/lib/watchlist';

const ALLOWED_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2 MB cap (client resizes to <=512px JPEG)

function extForMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

export async function GET() {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { data, error } = await supabaseAdmin
    .from('watchlist_persons')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const people = (data || []).map((p) => ({
    ...p,
    photoUrl: `/api/watchlist/${p.id}/photo`,
  }));

  return NextResponse.json({ people });
}

export async function POST(request: Request) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json();
    const fullName = String(body.fullName || '').trim();
    const alias = String(body.alias || '').trim() || null;
    const rawCategory = String(body.category || 'Suspect').trim();
    const category = (WATCHLIST_CATEGORIES as readonly string[]).includes(rawCategory)
      ? rawCategory
      : 'Suspect';
    const idNumber = String(body.idNumber || '').trim() || null;
    const phone = String(body.phone || '').trim() || null;
    const address = String(body.address || '').trim() || null;
    const notes = String(body.notes || '').trim() || null;

    const rawBase64 = String(body.photoBase64 || '').trim();
    const photoMimeType = String(body.photoMimeType || 'image/jpeg').trim().toLowerCase();

    if (!fullName) {
      return NextResponse.json({ error: 'Full name is required.' }, { status: 400 });
    }
    if (!ALLOWED_PHOTO_MIMES.has(photoMimeType)) {
      return NextResponse.json(
        { error: 'Photo must be a JPEG, PNG, or WebP image.' },
        { status: 400 }
      );
    }
    if (!rawBase64) {
      return NextResponse.json({ error: 'Reference photo is required.' }, { status: 400 });
    }

    const cleanedBase64 = rawBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
    const photoBuffer = Buffer.from(cleanedBase64, 'base64');

    if (photoBuffer.length === 0 || photoBuffer.length > MAX_PHOTO_BYTES) {
      return NextResponse.json(
        { error: 'Reference photo must be between 1 byte and 2 MB.' },
        { status: 400 }
      );
    }

    const id = crypto.randomUUID();
    const storagePath = `watchlist/${id}.${extForMime(photoMimeType)}`;

    const { error: uploadErr } = await supabaseAdmin.storage
      .from('evidence-vault')
      .upload(storagePath, photoBuffer, {
        contentType: photoMimeType,
        upsert: true,
      });

    if (uploadErr) throw uploadErr;

    const { data: person, error: insertErr } = await supabaseAdmin
      .from('watchlist_persons')
      .insert({
        id,
        full_name: fullName,
        alias,
        category,
        id_number: idNumber,
        phone,
        address,
        notes,
        photo_storage_path: storagePath,
        photo_mime_type: photoMimeType,
        added_by: user.full_name,
      })
      .select()
      .single();

    if (insertErr) {
      await supabaseAdmin.storage.from('evidence-vault').remove([storagePath]);
      throw insertErr;
    }

    return NextResponse.json(
      {
        person: {
          ...person,
          photoUrl: `/api/watchlist/${person.id}/photo`,
        },
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to register person';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
