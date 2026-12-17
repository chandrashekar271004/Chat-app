import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { toast } from 'sonner';
import { SERVER_URL } from '~/lib/api';
import { useAuth } from './AuthContext';
import { isEncryptedOutboxMessage, OUTBOX_REQUEST_EVENT, publishOutboxStatus, readOutbox, removeOutboxMessage, updateOutboxMessage, type OutboxMessage } from '~/utils/outbox';

interface SocketValue {
	socket: Socket | null;
	connected: boolean;
	/** ids of the people (that you chat with) who have the app open right now */
	onlineUsers: Set<string>;
}

const SocketContext = createContext<SocketValue>({ socket: null, connected: false, onlineUsers: new Set() });

export const SocketProvider = ({ children }: { children: ReactNode }) => {
	const { token, user } = useAuth();
	const [socket, setSocket] = useState<Socket | null>(null);
	const [connected, setConnected] = useState(false);
	const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());

	useEffect(() => {
		if (!token || !user) return;
		const s = io(SERVER_URL || undefined, { auth: { token }, transports: ['websocket', 'polling'] });
		s.on('connect', () => setConnected(true));
		s.on('disconnect', () => setConnected(false));
		let flushingOutbox = false;
		let flushRequestedAgain = false;
		let retryTimer: ReturnType<typeof setTimeout> | null = null;
		const retryFlush = (delay: number) => {
			if (retryTimer) clearTimeout(retryTimer);
			retryTimer = setTimeout(() => {
				retryTimer = null;
				requestFlush();
			}, Math.max(100, Math.min(delay, 30_000)));
		};
		const flushOutbox = async () => {
			if (!s.connected) return;
			if (flushingOutbox) {
				flushRequestedAgain = true;
				return;
			}
			flushingOutbox = true;
			try {
				while (s.connected) {
					let queued: OutboxMessage[];
					try {
						queued = readOutbox(user._id);
					} catch (error) {
						console.error('Could not read the offline message queue', error);
						toast.error('Saved offline messages could not be read.');
						break;
					}
					const next = queued[0];
					if (!next || next.state === 'blocked') break;
					if (!isEncryptedOutboxMessage(next)) {
						publishOutboxStatus({ id: next.id, chatId: next.chatId, status: 'failed' });
						break;
					}
					let result: { ok: boolean; error?: string; code?: string; retryAfterMs?: number };
					try {
						result = await new Promise<{ ok: boolean; error?: string; code?: string; retryAfterMs?: number }>((resolve, reject) => {
							s.timeout(10_000).emit(
								'newMessage',
								{ chatId: next.chatId, encryptedPayload: next.encryptedPayload, _id: next.id, replyTo: next.replyToId },
								(error: Error | null, response?: { ok: boolean; error?: string; code?: string; retryAfterMs?: number }) => {
									if (error) reject(error);
									else if (!response) reject(new Error('Message send was not acknowledged.'));
									else resolve(response);
								}
							);
						});
					} catch (error) {
						console.error('An offline message is still waiting for delivery', error);
						publishOutboxStatus({ id: next.id, chatId: next.chatId, status: 'failed' });
						break;
					}
					if (!result.ok) {
						if (['RATE_LIMITED', 'SPAM_GUARD', 'RATE_LIMITER_UNAVAILABLE'].includes(result.code || '')) {
							retryFlush((result.retryAfterMs || 1000) + 50);
							break;
						}
						try {
							updateOutboxMessage(user._id, next.id, 'blocked');
						} catch (error) {
							console.error('Could not mark an offline message as blocked', error);
							toast.error('The message could not be removed from the send queue.');
						}
						publishOutboxStatus({ id: next.id, chatId: next.chatId, status: 'failed' });
						toast.error(result.error || 'Could not send this message.');
						break;
					}
					publishOutboxStatus({ id: next.id, chatId: next.chatId, status: 'sent' });
					try {
						removeOutboxMessage(user._id, next.id);
					} catch (error) {
						console.error('Could not remove a sent message from the offline queue', error);
						toast.error('A sent message could not be cleared from the offline queue.');
						break;
					}
				}
			} finally {
				flushingOutbox = false;
				if (flushRequestedAgain && s.connected) {
					flushRequestedAgain = false;
					setTimeout(() => void flushOutbox(), 0);
				}
			}
		};
		const requestFlush = () => void flushOutbox();
		s.on('connect', requestFlush);
		window.addEventListener(OUTBOX_REQUEST_EVENT, requestFlush);
		s.on('onlineUsers', (ids: string[]) => setOnlineUsers(new Set(ids)));
		s.on('isOnline', ({ userId, online }: { userId: string; online: boolean }) =>
			setOnlineUsers((prev) => {
				const next = new Set(prev);
				if (online) next.add(userId);
				else next.delete(userId);
				return next;
			})
		);
		setSocket(s);
		if (s.connected) requestFlush();
		return () => {
			s.removeAllListeners();
			window.removeEventListener(OUTBOX_REQUEST_EVENT, requestFlush);
			if (retryTimer) clearTimeout(retryTimer);
			s.close();
			setSocket(null);
			setConnected(false);
			setOnlineUsers(new Set());
		};
	}, [token, user?._id]); // eslint-disable-line react-hooks/exhaustive-deps

	return <SocketContext.Provider value={{ socket, connected, onlineUsers }}>{children}</SocketContext.Provider>;
};

export const useSocket = () => useContext(SocketContext);

/** Listens to a socket event for as long as the component is mounted. The handler may change on every render. */
export const useSocketEvent = <T,>(event: string, handler: (payload: T) => void) => {
	const { socket } = useSocket();
	const saved = useRef(handler);
	saved.current = handler;
	useEffect(() => {
		if (!socket) return;
		const listener = (payload: T) => saved.current(payload);
		socket.on(event, listener);
		return () => {
			socket.off(event, listener);
		};
	}, [socket, event]);
};
