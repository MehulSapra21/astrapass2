import { NextResponse } from 'next/server';
import { generateAuthenticationOptions } from '@simplewebauthn/server';
import { supabaseAdmin } from '@/lib/supabase';
import { getWebAuthnConfig } from '@/lib/auth';

export async function POST(request: Request) {
  try {
    const { username } = await request.json();
    const cleanUsername = username?.trim().toLowerCase();

    const { data: user } = await supabaseAdmin
      .from('users')
      .select('*')
      .eq('username', cleanUsername)
      .maybeSingle();

    if (!user) {
      return NextResponse.json({ error: 'Account not found.' }, { status: 404 });
    }

    const { data: authenticators } = await supabaseAdmin
      .from('authenticators')
      .select('credential_id, transports')
      .eq('user_id', user.id);

    if (!authenticators || authenticators.length === 0) {
      return NextResponse.json({ error: 'No passkeys registered for this account.' }, { status: 400 });
    }

    const { rpID } = getWebAuthnConfig(request);

    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'preferred',
      allowCredentials: authenticators.map((a) => ({
        id: a.credential_id,
        transports: a.transports || undefined,
      })),
    });

    await supabaseAdmin
      .from('users')
      .update({ current_challenge: options.challenge })
      .eq('id', user.id);

    return NextResponse.json(options);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Login options failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
