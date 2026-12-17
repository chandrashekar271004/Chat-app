import { Loader2, MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import ChatList from '~/components/ChatList';
import { ConversationView } from '~/components/ConversationView';
import { NewChatDialog } from '~/components/NewChatDialog';
import { ProfileDialog } from '~/components/ProfileDialog';
import { StarredMessagesDialog } from '~/components/StarredMessagesDialog';
import { useSocketEvent } from '~/context/SocketContext';
import { useChatInbox } from '~/hooks/useChatInbox';
import { api } from '~/lib/api';
import type { ChatSummary, Message } from '~/types';

const TYPING_TIMEOUT_MS = 6000;

/** The whole app after login: the chat list on the left, the open chat on the right (one at a time on a phone) */
export const ChatsPage = () => {
	const navigate = useNavigate();
	const { chatId } = useParams();
	const { chats, loading, updateSettings } = useChatInbox(chatId);
	const unreadCount = chats.reduce((total, chat) => total + (chat.muted ? 0 : chat.unreadCount || 0), 0);
	const [showNewChat, setShowNewChat] = useState(false);
	const [showProfile, setShowProfile] = useState(false);
	const [showStarred, setShowStarred] = useState(false);
	const [typing, setTyping] = useState<Record<string, boolean>>({});

	// "typing…" in the chat list, for every chat (the open chat shows its own in the header)
	useSocketEvent<{ chatId: string }>('typing', ({ chatId: id }) => {
		setTyping((prev) => ({ ...prev, [id]: true }));
		setTimeout(() => setTyping((prev) => ({ ...prev, [id]: false })), TYPING_TIMEOUT_MS);
	});
	useSocketEvent<{ chatId: string }>('stopTyping', ({ chatId: id }) => setTyping((prev) => ({ ...prev, [id]: false })));
	useSocketEvent<{ chat: string }>('newMessageReceived', ({ chat: id }) => setTyping((prev) => ({ ...prev, [id]: false })));

	const fromList = chats.find((c) => c._id === chatId);
	// a link to a chat that is not in the list (yet): ask the server
	const { data: fetched, isLoading: fetching, isError } = useQuery({
		queryKey: ['chat', chatId],
		queryFn: async () => (await api.get(`/chats/${chatId}`)).data.chat as ChatSummary,
		enabled: !!chatId && !loading && !fromList,
		retry: false,
	});
	const chat = fromList || fetched;
	const openStarredMessage = (message: Message) => {
		setShowStarred(false);
		navigate(`/chats/${message.chat}?message=${encodeURIComponent(message._id)}`);
	};

	useEffect(() => {
		const chatName = chat?.name || chat?.partner?.name;
		const title = chatName ? `${chatName} · Vedaz Chat` : 'Vedaz Chat';
		document.title = unreadCount ? `(${unreadCount}) ${title}` : title;
	}, [chat?.name, chat?.partner?.name, unreadCount]);

	return (
		<div className='flex h-[100dvh] w-full overflow-hidden bg-white'>
			<>
				<ChatList
					chats={chats}
					loading={loading}
					typing={typing}
					onNewChat={() => setShowNewChat(true)}
					onProfile={() => setShowProfile(true)}
					onStarred={() => setShowStarred(true)}
					onUpdateSettings={updateSettings}
				/>
			</>

			<main className={clsx('min-h-0 min-w-0 flex-1 flex-col', chatId ? 'fixed inset-0 z-[100] flex md:static md:z-auto' : 'hidden md:flex')}>
				{!chatId ? (
					<section className='flex h-full flex-1 flex-col items-center justify-center bg-[#F7F3FA] px-8 text-center'>
						<div className='flex h-20 w-20 items-center justify-center rounded-full bg-purple-100 text-[#641368]'>
							<MessageCircle size={36} />
						</div>
						<h2 className='mt-5 text-2xl font-light text-gray-800'>Your chats</h2>
						<p className='mt-2 max-w-sm text-sm text-gray-500'>Pick a chat on the left to read it, or start a new one.</p>
					</section>
				) : chat ? (
					<ConversationView key={chat._id} chat={chat} chats={chats} />
				) : loading || fetching ? (
					<div className='flex h-full items-center justify-center bg-[#F7F3FA]'>
						<Loader2 className='animate-spin text-purple-500' />
					</div>
				) : (
					<div className='flex h-full items-center justify-center bg-[#F7F3FA] text-sm text-gray-500'>{isError ? 'This chat does not exist' : ''}</div>
				)}
			</main>

			{showNewChat && <NewChatDialog onClose={() => setShowNewChat(false)} />}
			{showProfile && <ProfileDialog onClose={() => setShowProfile(false)} />}
			{showStarred && <StarredMessagesDialog chats={chats} onClose={() => setShowStarred(false)} onOpenMessage={openStarredMessage} />}
		</div>
	);
};
