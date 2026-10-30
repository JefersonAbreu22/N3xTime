import { useEffect, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuthStore } from '../stores/authStore';

function QuerySession({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  useEffect(() => () => {
    void client.cancelQueries();
    client.clear();
  }, [client]);

  // Remount observers and forms when changing companies/users. Cached payroll
  // data and in-progress forms must never survive into another tenant session.
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export default function SessionQueryProvider({ children }: { children: ReactNode }) {
  const scope = useAuthStore(state => state.user
    ? `${state.user.company?.id ?? 'platform'}:${state.user.id}:${state.user.role}`
    : 'anonymous');
  return <QuerySession key={scope}>{children}</QuerySession>;
}
