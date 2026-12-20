'use client';

import { useState } from 'react';
import type { AuthUser } from '@/lib/api';
import { Dashboard } from '@/components/Dashboard';
import { LoginScreen } from '@/components/LoginScreen';

export default function HomePage() {
  const [session, setSession] = useState<{
    accessToken: string;
    refreshToken: string;
    user: AuthUser;
  } | null>(null);

  if (!session) {
    return <LoginScreen onLogin={(payload) => setSession(payload)} />;
  }

  return (
    <Dashboard
      token={session.accessToken}
      refreshToken={session.refreshToken}
      user={session.user}
      onLogout={() => setSession(null)}
    />
  );
}
