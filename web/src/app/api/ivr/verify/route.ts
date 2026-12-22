import { NextResponse } from 'next/server';
import { SignJWT, jwtVerify } from 'jose';
import { cookies } from 'next/headers';
import {
  clearPendingIvrSession,
  createSession,
  getPendingIvrSession,
  getSession,
  IVR_VERIFIED_COOKIE,
} from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import {
  verifyVoiceFrames,
  VOICE_MODEL,
  type AcousticSignature,
  type IvrVerificationMode,
  type VoiceFrameInput,
  type VoiceModelConfig,
} from '@/lib/ivrVoiceVerify';

const secret = new TextEncoder().encode(
  process.env.JWT_SECRET || 'fallback-dev-secret-change-me'
);

async function loadUserVoiceModel(userId: string): Promise<VoiceModelConfig | null> {
  const { data } = await supabaseAdmin
    .from('users')
    .select('ivr_voice_model')
    .eq('id', userId)
    .maybeSingle();

  return (data?.ivr_voice_model as VoiceModelConfig | null) || null;
}

export async function GET() {
  const cookieStore = await cookies();
  const token = cookieStore.get(IVR_VERIFIED_COOKIE)?.value;
  let ivrStatus: { verified: boolean; speaker?: string; score?: number; verifiedAt?: string } = {
    verified: false,
  };

  if (token) {
    try {
      const { payload } = await jwtVerify(token, secret);
      ivrStatus = {
        verified: payload.verified === true,
        speaker: payload.speaker as string,
        score: payload.score as number,
        verifiedAt: payload.verifiedAt as string,
      };
    } catch {
      ivrStatus = { verified: false };
    }
  }

  return NextResponse.json({
    ivrStatus,
    model: {
      modelName: VOICE_MODEL.modelName,
      speakerLabel: VOICE_MODEL.speakerLabel,
      acceptedBandHz: VOICE_MODEL.oneClassSvm.acceptedRangeHz,
      gaussianBandHz: VOICE_MODEL.regularizedGaussian.acceptedRangeHz,
      referenceStats: VOICE_MODEL.trainedOn.freqStatsHz,
      voicedFrames: VOICE_MODEL.trainedOn.voicedFrames,
      utteranceSegments: VOICE_MODEL.trainedOn.utteranceSegments,
      cvMetrics: VOICE_MODEL.validationMetrics.selectedModel,
    },
  });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const rawFrames = Array.isArray(body?.frames) ? (body.frames as VoiceFrameInput[]) : [];
    const mode: IvrVerificationMode =
      body?.mode === 'csv' || body?.mode === 'manual' ? body.mode : 'live';
    const caseId = typeof body?.caseId === 'string' ? body.caseId : undefined;
    const loginGate = body?.loginGate === true;
    const acousticSignature = (body?.acousticSignature || null) as AcousticSignature | null;
    const transcript = typeof body?.transcript === 'string' ? body.transcript : '';

    if (mode !== 'live') {
      return NextResponse.json(
        { error: 'Live microphone recording is required for IVR verification.' },
        { status: 400 }
      );
    }

    if (rawFrames.length === 0) {
      return NextResponse.json(
        { error: 'No voiced audio frames captured. Speak the phrase clearly into the microphone.' },
        { status: 400 }
      );
    }

    if (rawFrames.length > 5000) {
      return NextResponse.json(
        { error: 'Too many frames in a single request (max 5000).' },
        { status: 400 }
      );
    }

    const pendingUser = await getPendingIvrSession();
    const activeUser = pendingUser ? null : await getSession();

    if (loginGate && !pendingUser) {
      return NextResponse.json(
        { error: 'Passkey session expired. Please authenticate with your passkey again.' },
        { status: 401 }
      );
    }

    const targetUserId = pendingUser?.id || activeUser?.id;
    const userModel = targetUserId ? await loadUserVoiceModel(targetUserId) : null;

    if (!userModel || !userModel.acousticProfile || userModel.acousticProfile.mfcc?.length !== 12) {
      return NextResponse.json(
        {
          error:
            'This account does not have a saved vocal-tract voiceprint. Please re-enroll with your CSV and voice recording.',
        },
        { status: 400 }
      );
    }

    if (!acousticSignature || acousticSignature.mfcc?.length !== 12) {
      return NextResponse.json(
        { error: 'Could not extract a clear vocal-tract signature. Speak clearly and retry.' },
        { status: 400 }
      );
    }

    const expectedPhrase = pendingUser ? pendingUser.ivrPhrase : null;
    const result = verifyVoiceFrames(
      rawFrames,
      'live',
      userModel,
      acousticSignature,
      expectedPhrase,
      transcript
    );

    if (
      caseId &&
      activeUser &&
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY
    ) {
      try {
        const { appendCustodyLog } = await import('@/lib/custody');
        await appendCustodyLog({
          caseId,
          actorName: activeUser.full_name,
          actorRole: activeUser.role,
          action: result.verified
            ? 'IVR_VOICE_VERIFIED'
            : 'IVR_VOICE_ACCESS_DENIED',
          details: {
            speaker_profile: result.speakerLabel,
            challenge_phrase: expectedPhrase,
            phrase_matched: result.phraseMatched,
            factors_passed: `${result.passedFactors}/${result.totalFactors}`,
            timbre_passed: `${result.timbrePassed}/${result.timbreTotal}`,
            pitch_gate_passed: result.pitchGatePassed,
            median_freq_hz: result.medianFreqHz,
            verdict: result.verdict,
          },
        });
      } catch (logErr) {
        console.error('Optional IVR custody log skipped:', logErr);
      }
    }

    let sessionGranted = false;
    if (result.verified && pendingUser) {
      await clearPendingIvrSession();
      await createSession({
        id: pendingUser.id,
        username: pendingUser.username,
        full_name: pendingUser.full_name,
        role: pendingUser.role,
      });
      sessionGranted = true;
    }

    const response = NextResponse.json(
      { ...result, sessionGranted },
      { status: result.verified ? 200 : 403 }
    );

    if (result.verified) {
      const token = await new SignJWT({
        verified: true,
        speaker: result.speakerLabel,
        score: result.confidenceScore,
        passedFactors: result.passedFactors,
        medianFreqHz: result.medianFreqHz,
        verifiedAt: new Date().toISOString(),
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('30m')
        .sign(secret);

      response.cookies.set(IVR_VERIFIED_COOKIE, token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 30,
      });
    } else {
      response.cookies.delete(IVR_VERIFIED_COOKIE);
    }

    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'IVR verification failed';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
