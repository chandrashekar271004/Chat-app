import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '~/lib/api';
import { useAuth } from '~/context/AuthContext';
import { useSocket, useSocketEvent } from '~/context/SocketContext';
import type { EncryptedPayload, Message, MessageReaction, MessageReply, MessageStatus } from '~/types';
import { makeMessageId, mergeMessages } from '~/utils/messages';
import { enqueueOutboxMessage, OUTBOX_STATUS_EVENT, readOutbox, removeOutboxMessage, replaceOutboxMessage, requestOutboxFlush, updateOutboxMessage, type OutboxDeliveryStatus } from '~/utils/outbox';
import { toast } from 'sonner';
import { useEncryption } from '~/context/EncryptionContext';

type Pending = { text: string; replyTo?: MessageReply; replyToId?: string; createdAt: string; encryptedPayload?: EncryptedPayload };
type DeleteMode = 'me' | 'everyone';
type MessageDeletedEvent = { chatId: string; messageId: string; mode: DeleteMode; userId?: string; deletedAt?: string };

/**
 * Everything about one open conversation: its messages, sending (optimistic, with retry), ticks, typing.
 *
 * Sending: the message is shown at once as "sending" with an id made in the browser. The server saves it with the same
 * id and answers with `messageSent` ("sent"). No answer in 10 s -> "failed", and the retry button sends the same id again
 * (the server stores a message id only once, so a retry can never duplicate it).
 */
export const useConversation = (chatId: string, participantIds: string[]) => {
	const { user } = useAuth();
	const { socket } = useSocket();
	const { encrypt, decrypt, warmChat } = useEncryption();
	const queryClient = useQueryClient();
	const [messages, setMessages] = useState<Message[]>([]);
	const [loading, setLoading] = useState(true);
	const [loadingOlder, setLoadingOlder] = useState(false);
	const [hasMore, setHasMore] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [partnerTyping, setPartnerTyping] = useState(false);
	const pending = useRef(new Map<string, Pending>());
	const typingTimer = useRef<ReturnType<typeof setTimeout>>();
	const messagesRef = useRef<Message[]>([]);
	messagesRef.current = messages;
	const hasMoreRef = useRef(false);
	const loadingOlderRef = useRef(false);
	const me = user?._id ?? '';
	const participantIdsRef = useRef(participantIds);
	participantIdsRef.current = participantIds;

	const setStatus = useCallback((id: string, status: MessageStatus, onlyIf?: MessageStatus[]) => {
		setMessages((prev) => prev.map((m) => (m._id === id && (!onlyIf || onlyIf.includes(m.status)) ? { ...m, status } : m)));
	}, []);

	const restoreOutbox = useCallback(() => {
		if (!me) return;
		try {
			const queued = readOutbox(me).filter((item) => item.chatId === chatId);
			void Promise.all(
				queued.map(async (item) => {
					let encryptedPayload = item.encryptedPayload;
					if (!encryptedPayload && item.text) {
						encryptedPayload = await encrypt(chatId, item.id, item.text, participantIdsRef.current);
						replaceOutboxMessage(me, item.id, {
							id: item.id,
							chatId,
							encryptedPayload,
							replyToId: item.replyTo?._id ?? null,
							createdAt: item.createdAt,
							state: item.state,
						});
					}
					if (!encryptedPayload) throw new Error('An offline message has no text to encrypt.');
					const optimistic: Message = {
						_id: item.id,
						chat: item.chatId,
						sender: me,
						content: '',
						encryptedPayload,
						status: item.state === 'blocked' ? 'failed' : 'sending',
						createdAt: item.createdAt,
					};
					const decoded = await decrypt(optimistic);
					pending.current.set(item.id, {
						text: decoded.content || item.text || '',
						replyTo: item.replyTo ?? undefined,
						replyToId: item.replyToId ?? item.replyTo?._id,
						createdAt: item.createdAt,
						encryptedPayload,
					});
					return decoded;
				})
			).then((optimistic) => {
				setMessages((prev) => mergeMessages(prev, optimistic));
				requestOutboxFlush();
			}).catch((error) => {
				console.error('Could not encrypt a saved offline message', error);
				toast.error(errorMessage(error, 'A saved offline message could not be encrypted.'));
			});
		} catch (error) {
			console.error('Could not restore the offline message queue', error);
			toast.error('Saved offline messages could not be restored.');
		}
	}, [chatId, decrypt, me]);

	/** Tells the server that I have seen the partner's messages that are not yet "read" */
	const reportRead = useCallback(
		(list: Message[]) => {
			const ids = list.filter((m) => m.sender !== me && m.status !== 'read').map((m) => m._id);
			if (ids.length && socket && document.visibilityState === 'visible') socket.emit('messages_read', { chatId, messageIds: ids });
		},
		[socket, chatId, me]
	);

	// Loads the latest page. Messages still being sent stay in the list.
	const load = useCallback(async () => {
		const { data } = await api.get(`/messages/${chatId}`);
		hasMoreRef.current = Boolean(data.hasMore);
		setHasMore(hasMoreRef.current);
		const decoded = await Promise.all((data.messages as Message[]).map(decrypt));
		setMessages((prev) => mergeMessages(decoded, prev.filter((m) => m.status === 'sending' || m.status === 'failed')));
		reportRead(data.messages);
	}, [chatId, decrypt, reportRead]);

	const loadOlder = useCallback(async () => {
		if (loadingOlderRef.current) return false;
		const oldest = messagesRef.current.find((m) => m.status !== 'sending' && m.status !== 'failed');
		if (!oldest || !hasMoreRef.current) return false;
		loadingOlderRef.current = true;
		setLoadingOlder(true);
		try {
			const { data } = await api.get(`/messages/${chatId}`, { params: { limit: 50, before: oldest._id } });
			hasMoreRef.current = Boolean(data.hasMore);
			setHasMore(hasMoreRef.current);
			const decoded = await Promise.all((data.messages as Message[]).map(decrypt));
			setMessages((prev) => mergeMessages(prev, decoded));
			reportRead(data.messages);
			return true;
		} finally {
			loadingOlderRef.current = false;
			setLoadingOlder(false);
		}
	}, [chatId, decrypt, reportRead]);

	const loadUntilMessage = useCallback(async (messageId: string): Promise<boolean> => {
		if (messagesRef.current.some((message) => message._id === messageId)) return true;
		if (loadingOlderRef.current) return false;
		let cursor = messagesRef.current.find((message) => message.status !== 'sending' && message.status !== 'failed');
		if (!cursor || !hasMoreRef.current) return false;

		loadingOlderRef.current = true;
		setLoadingOlder(true);
		const loaded: Message[] = [];
		let more: boolean = hasMoreRef.current;
		try {
			while (cursor && more) {
				const { data } = await api.get(`/messages/${chatId}`, { params: { limit: 50, before: cursor._id } });
				const page = data.messages as Message[];
				if (!page.length) break;
				loaded.push(...(await Promise.all(page.map(decrypt))));
				more = Boolean(data.hasMore);
				cursor = page[0];
				if (page.some((message) => message._id === messageId)) break;
			}
			hasMoreRef.current = more;
			setHasMore(more);
			if (loaded.length) {
				setMessages((prev) => mergeMessages(prev, loaded));
				reportRead(loaded);
			}
			return loaded.some((message) => message._id === messageId);
		} finally {
			loadingOlderRef.current = false;
			setLoadingOlder(false);
		}
	}, [chatId, decrypt, reportRead]);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		setMessages([]);
		setHasMore(false);
		hasMoreRef.current = false;
		loadingOlderRef.current = false;
		setLoadingOlder(false);
		setPartnerTyping(false);
		pending.current.clear();
		void warmChat(chatId).catch((err) => {
			console.error('Could not load chat encryption keys', err);
		});
		restoreOutbox();
		load()
			.catch((err) => !cancelled && setError(errorMessage(err, 'Could not load messages')))
			.finally(() => !cancelled && setLoading(false));
		return () => {
			cancelled = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [chatId, !!socket, me]);

	// After a lost connection comes back, fetch what was missed meanwhile
	useEffect(() => {
		if (!socket) return;
		const onReconnect = () => load().catch(() => {});
		socket.io.on('reconnect', onReconnect);
		return () => {
			socket.io.off('reconnect', onReconnect);
		};
	}, [socket, load]);

	// coming back to this tab: what arrived meanwhile is now read
	useEffect(() => {
		const onVisible = () => reportRead(messagesRef.current);
		document.addEventListener('visibilitychange', onVisible);
		return () => document.removeEventListener('visibilitychange', onVisible);
	}, [reportRead]);

	useEffect(() => {
		const onOutboxStatus = (event: Event) => {
			const { detail } = event as CustomEvent<OutboxDeliveryStatus>;
			if (!detail || detail.chatId !== chatId) return;
			if (detail.status === 'sent') {
				pending.current.delete(detail.id);
				setStatus(detail.id, 'sent', ['sending', 'failed']);
			} else {
				setStatus(detail.id, 'failed', ['sending']);
			}
		};
		window.addEventListener(OUTBOX_STATUS_EVENT, onOutboxStatus);
		return () => window.removeEventListener(OUTBOX_STATUS_EVENT, onOutboxStatus);
	}, [chatId, setStatus]);

	useSocketEvent<Message>('messageSent', (msg) => {
		if (msg.chat !== chatId) return;
		void decrypt(msg).then((decoded) => {
			pending.current.delete(msg._id);
			setMessages((prev) => mergeMessages(prev, [decoded]));
		});
		try {
			removeOutboxMessage(me, msg._id);
		} catch (error) {
			console.error('Could not clear a delivered message from the offline queue', error);
			toast.error('A delivered message could not be cleared from the offline queue.');
		}
	});

	useSocketEvent<Message>('newMessageReceived', (msg) => {
		if (msg.chat !== chatId) return;
		void decrypt(msg).then((decoded) => {
			setMessages((prev) => mergeMessages(prev, [decoded]));
			setPartnerTyping(false);
		});
	});

	useSocketEvent<{ chatId: string; messageIds: string[]; status: MessageStatus }>('messages_status', (e) => {
		if (e.chatId !== chatId) return;
		setMessages((prev) => mergeMessages(prev, prev.filter((m) => e.messageIds.includes(m._id)).map((m) => ({ ...m, status: e.status }))));
	});

	useSocketEvent<{ chatId: string; messageId: string; reactions: MessageReaction[] }>('messageReactionsUpdated', (event) => {
		if (event.chatId !== chatId) return;
		setMessages((prev) => prev.map((message) => (message._id === event.messageId ? { ...message, reactions: event.reactions } : message)));
	});

	useSocketEvent<MessageDeletedEvent>('messageDeleted', (event) => {
		if (event.chatId !== chatId) return;
		if (event.mode === 'me') {
			if (event.userId === me) setMessages((prev) => prev.filter((message) => message._id !== event.messageId));
			return;
		}
		setMessages((prev) =>
			prev.map((message) =>
				message._id === event.messageId ? { ...message, content: '', encryptedPayload: null, attachments: [], reactions: [], deleted: true, deletedAt: event.deletedAt } : message
			)
		);
	});

	useSocketEvent<Message>('messageEdited', (edited) => {
		if (edited.chat !== chatId) return;
		void decrypt(edited).then((decoded) => setMessages((prev) => prev.map((message) => (message._id === decoded._id ? { ...message, ...decoded } : message))));
	});

	useSocketEvent<{ chatId: string; messageId: string; starred: boolean }>('messageStarred', (event) => {
		if (event.chatId !== chatId) return;
		setMessages((prev) => prev.map((message) => (message._id === event.messageId ? { ...message, starred: event.starred } : message)));
		void queryClient.invalidateQueries({ queryKey: ['starred'] });
	});

	useSocketEvent<{ chatId: string; senderId: string }>('typing', (e) => {
		if (e.chatId !== chatId || e.senderId === me) return;
		setPartnerTyping(true);
		clearTimeout(typingTimer.current);
		typingTimer.current = setTimeout(() => setPartnerTyping(false), 6000); // in case "stopTyping" never comes
	});
	useSocketEvent<{ chatId: string }>('stopTyping', (e) => e.chatId === chatId && setPartnerTyping(false));
	useEffect(() => () => clearTimeout(typingTimer.current), []);

	// Files and voice notes: a "Sending…" placeholder shows while they upload, then the real message replaces it
	const [uploads, setUploads] = useState<{ id: string; label: string }[]>([]);

	const sendFiles = useCallback(
		async (files: File[] | Blob, type: string, replyToId?: string, caption?: string) => {
			const list = Array.isArray(files) ? files : [files];
			if (!list.length) return;
			if (Array.isArray(files) && files.length > 5) return toast.info(`You can only send up to 5 ${type} at a time.`);
			const form = new FormData();
			form.append('chatId', chatId);
			const id = makeMessageId();
			if (caption?.trim()) {
				try {
					const encryptedPayload = await encrypt(chatId, id, caption.trim(), participantIdsRef.current);
					form.append('encryptedPayload', JSON.stringify(encryptedPayload));
				} catch (error) {
					toast.error(errorMessage(error, 'Could not encrypt the attachment caption'));
					return;
				}
			}
			form.append('id', id);
			if (replyToId) form.append('replyTo', replyToId);
			if (Array.isArray(files)) files.forEach((f) => form.append('files', f));
			else {
				// A voice note: named after the format the browser recorded, so it plays everywhere
				const mime = (files.type || 'audio/webm').split(';')[0];
				const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : 'webm';
				form.append('files', files, `${type}_${Date.now()}.${ext}`);
			}
			const uploadId = `upload-${Date.now()}-${Math.random().toString(36).slice(2)}`;
			const label = type === 'audio' ? 'voice message' : `${list.length} ${type.toLowerCase().replace(/s$/, '')}${list.length > 1 ? 's' : ''}`;
			setUploads((prev) => [...prev, { id: uploadId, label }]);
			try {
				const { data } = await api.post('/messages/attachments', form, { timeout: 120_000 });
				const decoded = await decrypt(data.message);
				setMessages((prev) => mergeMessages(prev, [decoded]));
			} catch (err) {
				toast.error(errorMessage(err, `Failed to send ${type}`));
			} finally {
				setUploads((prev) => prev.filter((u) => u.id !== uploadId));
			}
		},
		[chatId, decrypt, encrypt]
	);

	const send = useCallback(
		(text: string, replyTo?: MessageReply | null) => {
			const content = text.trim();
			if (!content) return;
			const id = makeMessageId();
			const createdAt = new Date().toISOString();
			try {
				if (!me) throw new Error('You must be signed in to queue a message.');
				setMessages((prev) => mergeMessages(prev, [{ _id: id, chat: chatId, sender: me, content, replyTo: replyTo ?? null, status: 'sending', createdAt }]));
				const pendingMessage: Pending = { text: content, replyTo: replyTo ?? undefined, replyToId: replyTo?._id, createdAt };
				pending.current.set(id, pendingMessage);
				void (async () => {
					try {
						const encryptedPayload = await encrypt(chatId, id, content, participantIdsRef.current);
						pendingMessage.encryptedPayload = encryptedPayload;
						enqueueOutboxMessage(me, { id, chatId, encryptedPayload, replyToId: pendingMessage.replyToId ?? null, createdAt, state: 'queued' });
						setMessages((prev) => prev.map((message) => message._id === id ? { ...message, encryptedPayload } : message));
						requestOutboxFlush();
					} catch (error) {
						console.error('Could not encrypt or queue a message', error);
						pending.current.delete(id);
						setStatus(id, 'failed');
						toast.error(errorMessage(error, 'This message could not be encrypted or queued.'));
					}
				})();
			} catch (error) {
				console.error('Could not save a message to the offline queue', error);
				setMessages((prev) => mergeMessages(prev, [{ _id: id, chat: chatId, sender: me, content, replyTo: replyTo ?? null, status: 'failed', createdAt }]));
				toast.error('This message could not be saved for sending.');
			}
			clearTimeout(typingTimer.current);
			socket?.emit('stopTyping', { chatId });
		},
		[chatId, encrypt, me, setStatus, socket]
	);

	const retry = useCallback(
		(id: string) => {
			const p = pending.current.get(id);
			if (!p) return;
			void (async () => {
				try {
					if (!me) throw new Error('You must be signed in to queue a message.');
					const encryptedPayload = p.encryptedPayload || await encrypt(chatId, id, p.text, participantIdsRef.current);
					p.encryptedPayload = encryptedPayload;
					const queued = readOutbox(me);
					if (queued.some((message) => message.id === id)) updateOutboxMessage(me, id, 'queued');
					else enqueueOutboxMessage(me, { id, chatId, encryptedPayload, replyToId: p.replyToId ?? null, createdAt: p.createdAt, state: 'queued' });
					setStatus(id, 'sending');
					requestOutboxFlush();
				} catch (error) {
					console.error('Could not encrypt or requeue a failed message', error);
					toast.error(errorMessage(error, 'This message could not be encrypted or added back to the send queue.'));
				}
			})();
		},
		[chatId, encrypt, me, setStatus]
	);

	const setReaction = useCallback(async (messageId: string, emoji: string | null) => {
		try {
			const { data } = await api.put<{ reactions: MessageReaction[] }>(`/messages/${messageId}/reactions`, { emoji });
			setMessages((prev) => prev.map((message) => (message._id === messageId ? { ...message, reactions: data.reactions } : message)));
		} catch (err) {
			toast.error(errorMessage(err, 'Could not update reaction'));
		}
	}, []);

	const deleteMessage = useCallback(async (messageId: string, mode: DeleteMode) => {
		try {
			const { data } = await api.delete<MessageDeletedEvent>(`/messages/${messageId}`, { data: { mode } });
			if (mode === 'me') {
				setMessages((prev) => prev.filter((message) => message._id !== messageId));
			} else {
				setMessages((prev) =>
					prev.map((message) =>
						message._id === messageId ? { ...message, content: '', encryptedPayload: null, attachments: [], reactions: [], deleted: true, deletedAt: data.deletedAt } : message
					)
				);
			}
		} catch (err) {
			toast.error(errorMessage(err, 'Could not delete message'));
		}
	}, []);

	const editMessage = useCallback(async (messageId: string, content: string) => {
		try {
			const encryptedPayload = await encrypt(chatId, messageId, content.trim(), participantIdsRef.current);
			const { data } = await api.patch<{ message: Message }>(`/messages/${messageId}`, { content: '', encryptedPayload });
			const decoded = await decrypt(data.message);
			setMessages((prev) => prev.map((message) => (message._id === messageId ? { ...message, ...decoded } : message)));
			return true;
		} catch (err) {
			toast.error(errorMessage(err, 'Could not encrypt or edit message'));
			return false;
		}
	}, [chatId, decrypt, encrypt]);

	const setStarred = useCallback(
		async (messageId: string, starred: boolean) => {
			try {
				const { data } = await api.put<{ starred: boolean }>(`/messages/${messageId}/star`, { starred });
				setMessages((prev) => prev.map((message) => (message._id === messageId ? { ...message, starred: data.starred } : message)));
				void queryClient.invalidateQueries({ queryKey: ['starred'] });
			} catch (error) {
				toast.error(errorMessage(error, 'Could not update the starred message'));
			}
		},
		[queryClient]
	);

	// "typing…" for the partner: sent at most every 2.5 s while I type, and "stopTyping" 2 s after the last key
	const lastTypingSent = useRef(0);
	const stopTimer = useRef<ReturnType<typeof setTimeout>>();
	const notifyTyping = useCallback(() => {
		const now = Date.now();
		if (now - lastTypingSent.current > 2500) {
			lastTypingSent.current = now;
			socket?.emit('typing', { chatId });
		}
		clearTimeout(stopTimer.current);
		stopTimer.current = setTimeout(() => {
			lastTypingSent.current = 0;
			socket?.emit('stopTyping', { chatId });
		}, 2000);
	}, [socket, chatId]);
	useEffect(() => () => clearTimeout(stopTimer.current), [chatId]);

	return { messages, uploads, loading, loadingOlder, hasMore, error, partnerTyping, send, sendFiles, retry, setReaction, setStarred, deleteMessage, editMessage, notifyTyping, loadOlder, loadUntilMessage };
};
