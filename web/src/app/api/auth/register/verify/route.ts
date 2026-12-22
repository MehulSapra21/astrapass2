import { NextResponse } from 'next/server';
import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { supabaseAdmin } from '@/lib/supabase';
import { createSession, getWebAuthnConfig } from '@/lib/auth';
import {
  buildUserVoiceModelFromCsv,
  type AcousticSignature,
  type VoiceModelConfig,
} from '@/lib/ivrVoiceVerify';

export async function POST(request: Request) {
  try {
    const {
      username,
      credential,
      ivrEnabled,
      ivrCsvText,
      ivrFileName,
      ivrAcousticProfile,
    } = await request.json();
    const cleanUsername = username?.trim().toLowerCase();

    const { data: user } = await supabaseAdmin
      .from('users')
      .select('*')
      .eq('username', cleanUsername)
      .single();

    if (!user || !user.current_challenge) {
      return NextResponse.json({ error: 'No active registration challenge found.' }, { status: 400 });
    }

    let voiceModel: VoiceModelConfig | null = null;
    if (ivrEnabled) {
      if (typeof ivrCsvText !== 'string' || !ivrCsvText.trim()) {
        return NextResponse.json(
          { error: 'Please upload a valid voice dataset CSV to enable IVR.' },
          { status: 400 }
        );
      }

      const validAcoustic: AcousticSignature | null =
        ivrAcousticProfile &&
        Array.isArray(ivrAcousticProfile.mfcc) &&
        ivrAcousticProfile.mfcc.length === 12 &&
        Array.isArray(ivrAcousticProfile.formantDiffs) &&
        ivrAcousticProfile.formantDiffs.length === 15
          ? (ivrAcousticProfile as AcousticSignature)
          : null;

      if (!validAcoustic) {
        return NextResponse.json(
          {
            error:
              'A 3-second live vocal-tract voiceprint is required when IVR login is enabled.',
          },
          { status: 400 }
        );
      }

      try {
        voiceModel = buildUserVoiceModelFromCsv(
          ivrCsvText,
          user.full_name,
          typeof ivrFileName === 'string' && ivrFileName.trim()
            ? ivrFileName.trim()
            : 'voice_dataset.csv',
          validAcoustic
        );
      } catch (csvErr) {
        const msg = csvErr instanceof Error ? csvErr.message : 'Invalid voice dataset CSV.';
        return NextResponse.json({ error: msg }, { status: 400 });
      }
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
        ivr_voice_model: ivrEnabled ? voiceModel : null,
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
      timbreEnrolled: Boolean(voiceModel?.acousticProfile),
      user,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Registration verification failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
