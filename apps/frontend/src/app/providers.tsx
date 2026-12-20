import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { authKey, useAuth } from '../features/auth/api';

const queryClient = new QueryClient({ defaultOptions: {
  queries: { staleTime: 5_000, retry: 1, refetchOnWindowFocus: true },
  mutations: { retry: false, networkMode: 'always' },
} });

export function QueryProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const SocketContext = createContext<Socket | null>(null);
export function useSocket() { return useContext(SocketContext); }

export function useSocketStatus(): 'connected' | 'disconnected' | 'connecting' {
  const socket = useSocket();
  const [status, setStatus] = useState<'connected' | 'disconnected' | 'connecting'>('disconnected');
  useEffect(() => {
    if (!socket) { setStatus('disconnected'); return; }
    const onConnect = () => setStatus('connected');
    const onDisconnect = () => setStatus('disconnected');
    socket.on('connect', onConnect).on('disconnect', onDisconnect).on('connect_error', onDisconnect);
    setStatus(socket.connected ? 'connected' : 'connecting');
    return () => { socket.off('connect', onConnect).off('disconnect', onDisconnect).off('connect_error', onDisconnect); };
  }, [socket]);
  return status;
}

export function SocketProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const cache = useQueryClient();
  const [socket, setSocket] = useState<Socket | null>(null);
  useEffect(() => {
    if (!('BroadcastChannel' in window)) return;
    const channel = new BroadcastChannel('tsuqueue-auth');
    channel.onmessage = () => {
      cache.clear();
      window.location.reload();
    };
    return () => channel.close();
  }, [cache]);

  const userId = auth.data?.user.id;
  const expiresAt = auth.data?.expiresAt;
  useEffect(() => {
    if (!userId) { setSocket(null); return; }
    const connection = io({ path: '/socket.io', withCredentials: true, autoConnect: false });
    connection.on('connect', () => { void cache.invalidateQueries(); });
    connection.on('disconnect', (reason) => {
      if (reason === 'io server disconnect') void cache.invalidateQueries({ queryKey: authKey });
    });
    connection.on('connect_error', () => { void cache.invalidateQueries({ queryKey: authKey }); });
    connection.on('queue:changed', () => { void cache.invalidateQueries({ queryKey: ['queue'] }); });
    connection.on('assessment:status', () => { void cache.invalidateQueries({ queryKey: ['assessments'] }); });
    connection.on('subjects:changed', () => {
      void cache.invalidateQueries({ queryKey: ['subjects'] });
      void cache.invalidateQueries({ queryKey: authKey });
      void cache.invalidateQueries({ queryKey: ['teachers'] });
    });
    connection.on('notification:new', () => { void cache.invalidateQueries({ queryKey: ['notifications'] }); });
    setSocket(connection);
    connection.connect();
    return () => { connection.disconnect(); };
  }, [userId, expiresAt, cache]);
  return <SocketContext.Provider value={socket}>{children}</SocketContext.Provider>;
}
