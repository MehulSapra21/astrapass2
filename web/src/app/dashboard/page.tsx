'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';

interface SessionUser {
  id: string;
  username: string;
  full_name: string;
  role: 'officer' | 'cyber' | 'court';
}

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data?.authenticated) router.replace('/');
        else setUser(data.user);
      });
  }, [router]);

  if (!user) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-8">
      <div className="max-w-3xl mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-6">
        <p className="text-xs uppercase tracking-widest text-emerald-400 mb-1">
          FIDO2 Authenticated Session Active
        </p>
        <h1 className="text-2xl font-bold">Welcome, {user.full_name}</h1>
        <p className="text-sm text-slate-400 mt-1">
          Username: <span className="text-slate-200">{user.username}</span> · Role:{' '}
          <span className="text-emerald-300 uppercase font-semibold">{user.role}</span>
        </p>
      </div>
    </main>
  );
}
