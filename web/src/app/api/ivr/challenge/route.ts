import { NextResponse } from 'next/server';
import { createPendingIvrSession, getPendingIvrSession } from '@/lib/auth';
import { pickChallengePhrase } from '@/lib/ivrVoiceVerify';

export async function POST() {
  const pendingUser = await getPendingIvrSession();
  if (!pendingUser) {
    return NextResponse.json(
      { error: 'Passkey verification required first.' },
      { status: 401 }
    );
  }

  const nextPhrase = pickChallengePhrase(pendingUser.ivrPhrase);
  await createPendingIvrSession(
    {
      id: pendingUser.id,
      username: pendingUser.username,
      full_name: pendingUser.full_name,
      role: pendingUser.role,
    },
    nextPhrase
  );

  return NextResponse.json({ phrase: nextPhrase });
}
