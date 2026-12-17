import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { api, errorMessage } from '~/lib/api';
import { useAuth } from '~/context/AuthContext';
import { useSocket, useSocketEvent } from '~/context/SocketContext';
import type { ChatSettings, ChatSettingsUpdate, ChatSummary, Message, MessageStatus } from '~/types';

export const INBOX_KEY = ['chats'];

const byLatest = (a: ChatSummary, b: ChatSummary) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime();
const byPinnedLatest = (a: ChatSummary, b: ChatSummary) => Number(!!b.pinned) - Number(!!a.pinned) || byLatest(a, b);
const isVisible = () => document.visibilityState === 'visible';

/**
 * The chat list: every chat with its last message and unread count, kept up to date by the live socket events.
 * It also answers the other side: a message that arrives is reported "delivered" (my app has it), or "read" when
 * its chat is open on screen right now.
 */
export const useChatInbox = (openChatId?: string) => {
	const { user } = useAuth();
	const { socket } = useSocket();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const openRef = useRef(openChatId);
	openRef.current = openChatId;

	const query = useQuery({
		queryKey: INBOX_KEY,
		queryFn: async () => (await api.get('/chats')).data.chats as ChatSummary[],
		enabled: !!user,
		refetchOnWindowFocus: false,
	});

	const update = useCallback(
		(fn: (chats: ChatSummary[]) => ChatSummary[]) => queryClient.setQueryData<ChatSummary[]>(INBOX_KEY, (prev) => fn(prev ?? [])),
		[queryClient]
	);

	/** A chat's unread badge goes away (the chat was opened) */
	const clearUnread = useCallback((chatId: string) => update((chats) => chats.map((c) => (c._id === chatId && c.unreadCount ? { ...c, unreadCount: 0 } : c))), [update]);

	const applyMessage = useCallback(
		(msg: Message, mine: boolean) => {
			const known = (queryClient.getQueryData<ChatSummary[]>(INBOX_KEY) ?? []).some((c) => c._id === msg.chat);
			if (!known) {
				// someone started a new chat with me
				queryClient.invalidateQueries({ queryKey: INBOX_KEY });
				return;
			}
			const looking = openRef.current === msg.chat && isVisible();
			update((chats) =>
				chats
					.map((c) =>
						c._id !== msg.chat
							? c
							: {
									...c,
									lastActivityAt: msg.createdAt,
									lastMessage: { _id: msg._id, type: msg.type, content: msg.content, encrypted: !!msg.encryptedPayload, systemEvent: msg.systemEvent, hasAttachments: !!msg.attachments?.length, senderId: msg.sender, status: msg.status, createdAt: msg.createdAt },
									unreadCount: mine || looking ? c.unreadCount : (c.unreadCount || 0) + 1,
								}
					)
					.sort(byPinnedLatest)
			);
		},
		[queryClient, update]
	);

	useSocketEvent<Message>('messageSent', (msg) => applyMessage(msg, true));

	useSocketEvent<Message>('newMessageReceived', (msg) => {
		applyMessage(msg, false);
		const isOpenChat = openRef.current === msg.chat;
		if (document.visibilityState === 'hidden' && !isOpenChat && 'Notification' in window && Notification.permission === 'granted') {
			const chat = queryClient.getQueryData<ChatSummary[]>(INBOX_KEY)?.find((item) => item._id === msg.chat);
			if (!chat?.muted) {
				try {
					const notification = new Notification(chat?.name || chat?.partner?.name || 'New message', {
						body: msg.content?.trim() || (msg.attachments?.length ? 'Sent an attachment' : 'New message'),
						tag: `vedaz-chat-${msg.chat}`,
						data: { chatId: msg.chat },
					});
					notification.onclick = () => {
						window.focus();
						navigate(`/chats/${msg.chat}`);
						notification.close();
					};
				} catch (error) {
					console.error('Could not show a browser notification', error);
				}
			}
		}
		const looking = isOpenChat && isVisible();
		socket?.emit(looking ? 'messages_read' : 'message_delivered', { chatId: msg.chat, messageIds: [msg._id] });
	});

	useSocketEvent<{ userId: string; name: string; about: string; avatarUrl: string }>('userProfileUpdated', (profile) => {
		const updatePartner = (chat: ChatSummary): ChatSummary => {
			const updateUser = (person: ChatSummary['participants'][number]) =>
				person._id === profile.userId ? { ...person, name: profile.name, about: profile.about, avatarUrl: profile.avatarUrl } : person;
			return {
				...chat,
				partner: chat.partner?._id === profile.userId ? updateUser(chat.partner) : chat.partner,
				participants: chat.participants.map(updateUser),
			};
		};
		update((chats) => chats.map(updatePartner));
		queryClient.setQueriesData<ChatSummary>({ queryKey: ['chat'] }, (chat) => (chat ? updatePartner(chat) : chat));
	});

	useSocketEvent<{ chatId: string }>('groupUpdated', ({ chatId }) => {
		void queryClient.invalidateQueries({ queryKey: INBOX_KEY });
		void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
	});

	useSocketEvent<{ chatId: string }>('groupRemoved', ({ chatId }) => {
		update((chats) => chats.filter((chat) => chat._id !== chatId));
		queryClient.removeQueries({ queryKey: ['chat', chatId] });
		if (openRef.current === chatId) navigate('/chats');
	});

	// ticks of my last message in a chat changed
	useSocketEvent<{ chatId: string; messageIds: string[]; status: MessageStatus }>('messages_status', ({ chatId, messageIds, status }) =>
		update((chats) =>
			chats.map((c) => (c._id === chatId && c.lastMessage?._id && messageIds.includes(c.lastMessage._id) ? { ...c, lastMessage: { ...c.lastMessage, status } } : c))
		)
	);

	useSocketEvent<ChatSettings & { chatId: string }>('chatSettingsUpdated', ({ chatId, ...settings }) => {
		update((chats) => chats.map((chat) => (chat._id === chatId ? { ...chat, ...settings } : chat)).sort(byPinnedLatest));
		queryClient.setQueriesData<ChatSummary>({ queryKey: ['chat', chatId] }, (chat) => (chat ? { ...chat, ...settings } : chat));
	});

	useSocketEvent<{ chatId: string; messageId: string }>('messageDeleted', () => {
		queryClient.invalidateQueries({ queryKey: INBOX_KEY });
	});

	useSocketEvent<Message>('messageEdited', () => {
		queryClient.invalidateQueries({ queryKey: INBOX_KEY });
	});

	useSocketEvent<{ chatId: string; messageId: string; starred: boolean }>('messageStarred', () => {
		void queryClient.invalidateQueries({ queryKey: ['starred'] });
	});

	// the chat on screen has no unread messages
	useEffect(() => {
		if (openChatId && isVisible()) clearUnread(openChatId);
	}, [openChatId, query.data, clearUnread]);

	useEffect(() => {
		const onVisibilityChange = () => {
			if (isVisible() && openRef.current) clearUnread(openRef.current);
		};
		document.addEventListener('visibilitychange', onVisibilityChange);
		return () => document.removeEventListener('visibilitychange', onVisibilityChange);
	}, [clearUnread]);

	const updateSettings = useCallback(
		async (chatId: string, changes: ChatSettingsUpdate) => {
			try {
				const { data } = await api.patch<{ settings: ChatSettings }>(`/chats/${chatId}/settings`, changes);
				const settings = data.settings;
				update((chats) => chats.map((chat) => (chat._id === chatId ? { ...chat, ...settings } : chat)).sort(byPinnedLatest));
				queryClient.setQueriesData<ChatSummary>({ queryKey: ['chat', chatId] }, (chat) => (chat ? { ...chat, ...settings } : chat));
			} catch (error) {
				toast.error(errorMessage(error, 'Could not update chat settings'));
			}
		},
		[queryClient, update]
	);

	return { chats: query.data ?? [], loading: query.isLoading, error: query.error, clearUnread, updateSettings };
};
