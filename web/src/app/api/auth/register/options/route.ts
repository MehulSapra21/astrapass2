import { NextResponse } from 'next/server';
import { generateRegistrationOptions } from '@simplewebauthn/server';
import { supabaseAdmin } from '@/lib/supabase';
import { getWebAuthnConfig, UserRole } from '@/lib/auth';

export async function POST(request: Request) {
  try {
    const { username, fullName, role } = (await request.json()) as {
      username: string;
      fullName: string;
      role: UserRole;
    };

    const cleanUsername = username?.trim().toLowerCase();
    if (!cleanUsername || !fullName?.trim() || !['officer', 'cyber', 'court'].includes(role)) {
      return NextResponse.json({ error: 'Valid username, full name, and role are required.' }, { status: 400 });
    }

    // Check if user already exists
    let { data: user } = await supabaseAdmin
      .from('users')
      .select('*')
      .eq('username', cleanUsername)
      .maybeSingle();

    if (!user) {
      const { data: newUser, error: insertError } = await supabaseAdmin
        .from('users')
        .insert({
          username: cleanUsername,
          full_name: fullName.trim(),
          role,
        })
        .select()
        .single();

      if (insertError) throw insertError;
      user = newUser;
    }

    const { data: existingAuths } = await supabaseAdmin
      .from('authenticators')
      .select('credential_id')
      .eq('user_id', user.id);

    const { rpID, rpName } = getWebAuthnConfig(request);

    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userID: new TextEncoder().encode(user.id),
      userName: user.username,
      userDisplayName: user.full_name,
      attestationType: 'none',
      excludeCredentials: (existingAuths || []).map((auth) => ({
        id: auth.credential_id,
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });

    await supabaseAdmin
      .from('users')
      .update({ current_challenge: options.challenge })
      .eq('id', user.id);

    return NextResponse.json(options);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Registration options failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
