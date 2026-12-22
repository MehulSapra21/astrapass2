import { NextResponse } from 'next/server';
import { SignJWT } from 'jose';
import {
  clearPendingIvrSession,
  createSession,
  getPendingIvrSession,
  getSession,
  IVR_VERIFIED_COOKIE,
} from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import {
  evaluateCybercupVoice,
  isValidBiometricProfile,
} from '@/lib/cybercupVoice';

const secret = new TextEncoder().encode(
  process.env.JWT_SECRET || 'fallback-dev-secret-change-me'
);

export async function POST(request: Request) {
  try {
    const { transcript, voiceprint, loginGate, caseId } = await request.json();

    if (!transcript || !isValidBiometricProfile(voiceprint)) {
      return NextResponse.json(
        { error: 'Missing required voiceprint or transcript. Speak clearly and try again.' },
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

    const targetUser = pendingUser || activeUser;
    if (!targetUser) {
      return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });
    }

    const { data: dbUser } = await supabaseAdmin
      .from('users')
      .select('ivr_voice_model')
      .eq('id', targetUser.id)
      .single();

    if (!dbUser || !isValidBiometricProfile(dbUser.ivr_voice_model)) {
      return NextResponse.json(
        {
          error:
            'Legacy or incomplete voiceprint detected. Please enroll a new account with your 3.5s voiceprint.',
        },
        { status: 403 }
      );
    }

    const expectedPhrase = pendingUser ? pendingUser.ivrPhrase : '';
    const { status, payload } = evaluateCybercupVoice(
      dbUser.ivr_voice_model,
      voiceprint,
      expectedPhrase,
      transcript,
      targetUser.username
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
          action: payload.verified ? 'IVR_VOICE_VERIFIED' : 'IVR_VOICE_ACCESS_DENIED',
          details: {
            passed_tests: `${payload.passedCount}/12`,
            composite_score: payload.compositeScore,
            incoming_f0: payload.incomingF0,
          },
        });
      } catch (logErr) {
        console.error('Optional IVR custody log skipped:', logErr);
      }
    }

    let sessionGranted = false;
    if (payload.verified && pendingUser) {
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
      { ...payload, sessionGranted },
      { status }
    );

    if (payload.verified) {
      const token = await new SignJWT({
        verified: true,
        speaker: targetUser.full_name,
        passedCount: payload.passedCount,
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
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'IVR verification failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
