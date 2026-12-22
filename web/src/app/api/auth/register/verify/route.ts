import { NextResponse } from 'next/server';
import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { supabaseAdmin } from '@/lib/supabase';
import { createSession, getWebAuthnConfig } from '@/lib/auth';
import { isValidBiometricProfile, type BiometricProfile } from '@/lib/cybercupVoice';

export async function POST(request: Request) {
  try {
    const { username, credential, ivrEnabled, voiceprint } = await request.json();
    const cleanUsername = username?.trim().toLowerCase();

    const { data: user } = await supabaseAdmin
      .from('users')
      .select('*')
      .eq('username', cleanUsername)
      .single();

    if (!user || !user.current_challenge) {
      return NextResponse.json(
        { error: 'No active registration challenge found.' },
        { status: 400 }
      );
    }

    let validProfile: BiometricProfile | null = null;
    if (ivrEnabled) {
      if (!isValidBiometricProfile(voiceprint)) {
        return NextResponse.json(
          { error: 'Please record your 3.5-second baseline voiceprint before enrolling.' },
          { status: 400 }
        );
      }
      validProfile = voiceprint;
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

    const { error: updateErr } = await supabaseAdmin
      .from('users')
      .update({
        current_challenge: null,
        ivr_enabled: Boolean(ivrEnabled),
        ivr_voice_model: ivrEnabled ? validProfile : null,
      })
      .eq('id', user.id);

    if (updateErr) throw updateErr;

    await createSession({
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
    });

    return NextResponse.json({
      verified: true,
      ivrLinked: Boolean(ivrEnabled),
      user,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Registration verification failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
