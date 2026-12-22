import { SignJWT, jwtVerify } from 'jose';
import { cookies } from 'next/headers';

export type UserRole = 'officer' | 'cyber' | 'court';

export interface SessionUser {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
}

export interface PendingIvrSession extends SessionUser {
  ivrPhrase: string;
}

const COOKIE_NAME = 'astrapass_session';
const PENDING_IVR_COOKIE = 'astrapass_pending_ivr';
export const IVR_VERIFIED_COOKIE = 'astrapass_ivr_verified';

const secret = new TextEncoder().encode(
  process.env.JWT_SECRET || 'fallback-dev-secret-change-me'
);

export async function createSession(user: SessionUser) {
  const token = await new SignJWT({ ...user })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(secret);

  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 12,
  });
}

export async function getSession(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, secret);
    return {
      id: payload.id as string,
      username: payload.username as string,
      full_name: payload.full_name as string,
      role: payload.role as UserRole,
    };
  } catch {
    return null;
  }
}

export async function clearSession() {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
  cookieStore.delete(PENDING_IVR_COOKIE);
  cookieStore.delete(IVR_VERIFIED_COOKIE);
}

export async function createPendingIvrSession(user: SessionUser, ivrPhrase: string) {
  const token = await new SignJWT({ ...user, ivrPhrase, scope: 'pending_ivr' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(secret);

  const cookieStore = await cookies();
  cookieStore.set(PENDING_IVR_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 5,
  });
}

export async function getPendingIvrSession(): Promise<PendingIvrSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(PENDING_IVR_COOKIE)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, secret);
    if (payload.scope !== 'pending_ivr') return null;
    return {
      id: payload.id as string,
      username: payload.username as string,
      full_name: payload.full_name as string,
      role: payload.role as UserRole,
      ivrPhrase: (payload.ivrPhrase as string) || 'SOLAR RIVER',
    };
  } catch {
    return null;
  }
}

export async function clearPendingIvrSession() {
  const cookieStore = await cookies();
  cookieStore.delete(PENDING_IVR_COOKIE);
}

/**
 * Automatically resolves WebAuthn RP ID & Origin for localhost AND Vercel.
 */
export function getWebAuthnConfig(request: Request) {
  const hostHeader =
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host') ||
    'localhost:3000';
  const protoHeader =
    request.headers.get('x-forwarded-proto') ||
    (hostHeader.includes('localhost') ? 'http' : 'https');

  const rpID = hostHeader.split(':')[0];
  const origin = `${protoHeader}://${hostHeader}`;
  const rpName = process.env.NEXT_PUBLIC_RP_NAME || 'AstraPass Forensic Vault';

  return { rpID, origin, rpName };
}

export async function createCollectorToken(caseId: string, caseCode: string) {
  return await new SignJWT({ caseId, caseCode, scope: 'collector' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('2h')
    .sign(secret);
}

export async function verifyCollectorToken(authHeader: string | null) {
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  try {
    const { payload } = await jwtVerify(token, secret);
    if (payload.scope !== 'collector') return null;
    return {
      caseId: payload.caseId as string,
      caseCode: payload.caseCode as string,
    };
  } catch {
    return null;
  }
}
