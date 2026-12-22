import { NextResponse } from 'next/server';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { supabaseAdmin } from '@/lib/supabase';
import {
  clearSession,
  createPendingIvrSession,
  createSession,
  getWebAuthnConfig,
} from '@/lib/auth';
import { isValidBiometricProfile, pickCybercupPhrase } from '@/lib/cybercupVoice';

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
      return NextResponse.json({ error: 'No active login challenge.' }, { status: 400 });
    }

    const { data: authRecord } = await supabaseAdmin
      .from('authenticators')
      .select('*')
      .eq('user_id', user.id)
      .eq('credential_id', credential.id)
      .single();

    if (!authRecord) {
      return NextResponse.json({ error: 'Unrecognized passkey.' }, { status: 400 });
    }

    const { rpID, origin } = getWebAuthnConfig(request);

    const verification = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: user.current_challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
      credential: {
        id: authRecord.credential_id,
        publicKey: new Uint8Array(Buffer.from(authRecord.public_key, 'base64url')),
        counter: Number(authRecord.counter),
        transports: authRecord.transports || undefined,
      },
    });

    if (!verification.verified) {
      return NextResponse.json({ error: 'Passkey authentication failed.' }, { status: 400 });
    }

    await supabaseAdmin
      .from('authenticators')
      .update({ counter: verification.authenticationInfo.newCounter })
      .eq('id', authRecord.id);

    await supabaseAdmin
      .from('users')
      .update({ current_challenge: null })
      .eq('id', user.id);

    const sessionUser = {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
    };

    if (user.ivr_enabled) {
      const challengePhrase = pickCybercupPhrase();
      await clearSession();
      await createPendingIvrSession(sessionUser, challengePhrase);

      const enrolled = isValidBiometricProfile(user.ivr_voice_model)
        ? { f0: user.ivr_voice_model.f0, centroid: user.ivr_voice_model.centroid }
        : null;

      return NextResponse.json({
        verified: true,
        requiresIvr: true,
        challengePhrase,
        enrolledSummary: enrolled,
        user,
      });
    }

    await createSession(sessionUser);
    return NextResponse.json({ verified: true, requiresIvr: false, user });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Login verification failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
