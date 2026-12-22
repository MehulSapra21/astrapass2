import { NextResponse } from 'next/server';
import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { supabaseAdmin } from '@/lib/supabase';
import { createSession, getWebAuthnConfig } from '@/lib/auth';

export async function POST(request: Request) {
  try {
    const { username, credential } = await request.json();
    const cleanUsername = username?.trim().toLowerCase();

    const { data: user } = await supabaseAdmin
      .from('users')
      .select('*')
      .eq('username', cleanUsername)
      .single();

    if (!user || !user.current_challenge) {
      return NextResponse.json({ error: 'No active registration challenge found.' }, { status: 400 });
    }

    const { rpID, origin } = getWebAuthnConfig(request);

    const verification = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge: user.current_challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return NextResponse.json({ error: 'Passkey verification failed.' }, { status: 400 });
    }

    const { credential: regCred } = verification.registrationInfo;

    const { error: saveErr } = await supabaseAdmin.from('authenticators').insert({
      user_id: user.id,
      credential_id: regCred.id,
      public_key: Buffer.from(regCred.publicKey).toString('base64url'),
      counter: regCred.counter,
      transports: regCred.transports || [],
    });

    if (saveErr) throw saveErr;

    await supabaseAdmin
      .from('users')
      .update({ current_challenge: null })
      .eq('id', user.id);

    await createSession({
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
    });

    return NextResponse.json({ verified: true, user });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Registration verification failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
