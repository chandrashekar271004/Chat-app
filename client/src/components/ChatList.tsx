import { Archive, ArchiveRestore, Bell, BellOff, BellRing, CheckCheck, LogOut, MessageSquarePlus, MoreHorizontal, Pin, PinOff, Search, Star, UserRound, UsersRound } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '~/components/ui/dropdown-menu';
import { useAuth } from '~/context/AuthContext';
import { fileUrl } from '~/lib/api';
import type { ChatSettingsUpdate, ChatSummary } from '~/types';
import { formatListTime } from '~/utils/format';
import { previewOf } from '~/utils/messages';

type Filter = 'all' | 'unread' | 'archived';

interface ChatListProps {
	chats: ChatSummary[];
	loading: boolean;
	/** chats whose partner is typing right now */
	typing?: Record<string, boolean>;
	onNewChat: () => void;
	onProfile: () => void;
	onStarred: () => void;
	onUpdateSettings: (chatId: string, changes: ChatSettingsUpdate) => void;
}

const TypingText = () => <span className='font-medium text-green-600'>typing…</span>;

const UnreadBadge = ({ count }: { count?: number }) =>
	count ? (
		<span className='flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[#641368] px-1.5 text-[11px] font-bold text-white'>{count > 99 ? '99+' : count}</span>
	) : null;

const Avatar = ({ src, alt }: { src?: string; alt: string }) => (
	<img
		src={src ? fileUrl(src) : '/assets/person.jpg'}
		alt={alt}
		className='h-12 w-12 shrink-0 rounded-full object-cover'
		onError={(e) => {
			e.currentTarget.src = '/assets/person.jpg';
		}}
	/>
);

const Row = ({
	avatar,
	title,
	time,
	subtitle,
	badge,
	active,
	pinned,
	muted,
	archived,
	onClick,
	onTogglePin,
	onToggleMute,
	onToggleArchive,
}: {
	avatar: React.ReactNode;
	title: React.ReactNode;
	time?: React.ReactNode;
	subtitle: React.ReactNode;
	badge?: React.ReactNode;
	active?: boolean;
	pinned: boolean;
	muted: boolean;
	archived: boolean;
	onClick: () => void;
	onTogglePin: () => void;
	onToggleMute: () => void;
	onToggleArchive: () => void;
}) => (
	<div className={`group flex w-full items-center gap-1 transition-colors ${active ? 'bg-purple-50' : ''}`}>
		<button type='button' onClick={onClick} className='flex min-w-0 flex-1 items-center gap-3 px-3 text-left hover:bg-gray-50'>
			{avatar}
			<div className='flex min-w-0 flex-1 flex-col justify-center border-b border-gray-100 py-3'>
				<div className='flex items-center justify-between gap-2'>
					<span className='flex min-w-0 items-center gap-1 truncate text-[16px] font-medium capitalize text-gray-900'>
						<span className='truncate'>{title}</span>
						{pinned && <Pin size={13} className='shrink-0 text-[#641368]' aria-label='Pinned' />}
						{muted && <BellOff size={13} className='shrink-0 text-gray-400' aria-label='Muted' />}
					</span>
					{time && <span className='shrink-0 text-xs text-gray-500'>{time}</span>}
				</div>
				<div className='mt-0.5 flex items-center justify-between gap-2'>
					<span className='flex min-w-0 items-center gap-1 truncate text-sm text-gray-500'>{subtitle}</span>
					{badge}
				</div>
			</div>
		</button>
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button type='button' aria-label='Chat options' title='Chat options' className='mr-2 rounded-full p-1.5 text-gray-500 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-300 md:opacity-0 md:group-hover:opacity-100'>
					<MoreHorizontal size={18} />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end'>
				<DropdownMenuItem onSelect={onTogglePin}>{pinned ? <PinOff /> : <Pin />}{pinned ? 'Unpin chat' : 'Pin chat'}</DropdownMenuItem>
				<DropdownMenuItem onSelect={onToggleMute}>{muted ? <Bell /> : <BellOff />}{muted ? 'Unmute chat' : 'Mute chat'}</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={onToggleArchive}>{archived ? <ArchiveRestore /> : <Archive />}{archived ? 'Unarchive chat' : 'Archive chat'}</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	</div>
);

let savedListScrollTop = 0;

const ChatList = ({ chats, loading, typing = {}, onNewChat, onProfile, onStarred, onUpdateSettings }: ChatListProps) => {
	const navigate = useNavigate();
	const { chatId } = useParams();
	const { logout, user } = useAuth();
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState<Filter>('all');
	const notificationsSupported = typeof Notification !== 'undefined';
	const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(
		notificationsSupported ? Notification.permission : 'denied'
	);
	const listRef = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (listRef.current) listRef.current.scrollTop = savedListScrollTop;
	}, [chats.length > 0]);

	const unreadChats = chats.filter((c) => !c.archived && c.unreadCount).length;
	const archivedChats = chats.filter((c) => c.archived).length;
	const q = query.trim().toLowerCase();
	const shown = useMemo(
		() =>
			chats
				.filter(
					(c) =>
						(!q || (c.name || c.partner?.name || '').toLowerCase().includes(q)) &&
						(filter === 'archived' ? !!c.archived : !c.archived && (filter === 'unread' ? !!c.unreadCount : true))
				)
				.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()),
		[chats, q, filter]
	);
	const filters: { id: Filter; label: string; count?: number }[] = [
		{ id: 'all', label: 'All' },
		{ id: 'unread', label: 'Unread', count: unreadChats },
		{ id: 'archived', label: 'Archived', count: archivedChats },
	];
	const notificationLabel = !notificationsSupported
		? 'Browser notifications are not supported'
		: notificationPermission === 'granted'
			? 'Browser notifications are enabled'
			: notificationPermission === 'denied'
				? 'Notifications are blocked; change this site’s browser settings'
				: 'Enable browser notifications';

	const enableNotifications = async () => {
		if (!notificationsSupported || notificationPermission !== 'default') return;
		try {
			const permission = await Notification.requestPermission();
			setNotificationPermission(permission);
			if (permission === 'granted') toast.success('Browser notifications enabled');
			else if (permission === 'denied') toast.info('Notifications are blocked. You can change this in your browser’s site settings.');
		} catch (error) {
			console.error('Could not request browser notification permission', error);
			toast.error('Could not enable browser notifications.');
		}
	};

	return (
		<aside className={`${chatId ? 'hidden md:flex' : 'flex'} min-h-0 w-full shrink-0 flex-col border-r border-gray-200 bg-white md:w-[340px] lg:w-[380px]`}>
			<div className='flex items-center gap-2 px-4 pb-2 pt-4'>
				<h1 className='flex-1 text-[22px] font-bold text-[#641368]'>Chats</h1>
				<button type='button' aria-label='New chat' title='New chat' onClick={onNewChat} className='rounded-full p-2 text-gray-600 hover:bg-gray-100'>
					<MessageSquarePlus size={22} />
				</button>
				<button type='button' aria-label='Starred messages' title='Starred messages' onClick={onStarred} className='rounded-full p-2 text-gray-600 hover:bg-gray-100'>
					<Star size={20} />
				</button>
				<button
					type='button'
					aria-label={notificationLabel}
					title={notificationLabel}
					onClick={() => void enableNotifications()}
					disabled={!notificationsSupported || notificationPermission !== 'default'}
					className='rounded-full p-2 text-gray-600 hover:bg-gray-100 disabled:cursor-default disabled:opacity-60'
				>
					{notificationPermission === 'granted' ? <BellRing size={20} /> : <Bell size={20} />}
				</button>
				<button type='button' aria-label='Edit profile' title='Edit profile' onClick={onProfile} className='rounded-full p-2 text-gray-600 hover:bg-gray-100'>
					<UserRound size={20} />
				</button>
				<button type='button' aria-label='Log out' title='Log out' onClick={logout} className='rounded-full p-2 text-gray-600 hover:bg-gray-100'>
					<LogOut size={20} />
				</button>
			</div>

			<div className='px-3 pb-2'>
				<label className='flex h-10 items-center gap-3 rounded-full bg-gray-100 px-4 text-gray-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-purple-200'>
					<Search size={18} />
					<input value={query} onChange={(e) => setQuery(e.target.value)} placeholder='Search chats' aria-label='Search chats' className='min-w-0 flex-1 bg-transparent text-[15px] text-gray-900 outline-none placeholder:text-gray-500' />
				</label>
			</div>

			<div className='flex gap-2 overflow-x-auto px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'>
				{filters.map((f) => (
					<button
						key={f.id}
						type='button'
						onClick={() => setFilter(f.id)}
						className={`flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition-colors ${filter === f.id ? 'bg-purple-100 text-[#641368]' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
					>
						{f.label}
						{!!f.count && <span className='rounded-full bg-[#641368] px-1.5 text-[11px] font-semibold leading-4 text-white'>{f.count}</span>}
					</button>
				))}
			</div>

			<div
				ref={listRef}
				onScroll={(e) => {
					savedListScrollTop = e.currentTarget.scrollTop;
				}}
				className='min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-width:thin]'
			>
				{loading
					? Array.from({ length: 6 }).map((_, i) => (
							<div key={i} className='flex items-center gap-3 px-3 py-3'>
								<div className='h-12 w-12 animate-pulse rounded-full bg-gray-200' />
								<div className='flex-1 space-y-2'>
									<div className='h-3 w-1/2 animate-pulse rounded bg-gray-200' />
									<div className='h-3 w-3/4 animate-pulse rounded bg-gray-100' />
								</div>
							</div>
					  ))
					: shown.map((chat) => {
							const last = chat.lastMessage;
							const unread = chat.unreadCount || 0;
							const mine = !!last && last.senderId === user?._id;
							return (
								<Row
									key={chat._id}
									active={chatId === chat._id}
									avatar={chat.type === 'group' ? <div className='flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-purple-100 text-[#641368]'><UsersRound size={22} /></div> : <Avatar src={chat.partner?.avatarUrl} alt={chat.partner?.name || 'User'} />}
									title={chat.name || chat.partner?.name || 'Deleted user'}
									time={<span className={unread ? 'font-semibold text-[#641368]' : ''}>{formatListTime(last?.createdAt || chat.lastActivityAt)}</span>}
									subtitle={
										typing[chat._id] ? (
											<TypingText />
										) : (
											<>
												{mine && last && <CheckCheck size={16} className={`shrink-0 ${last.status === 'read' ? 'text-purple-500' : 'text-gray-400'}`} />}
												{chat.type === 'group' && last && last.type !== 'system' && <span className='shrink-0'>{mine ? 'You: ' : `${chat.participants.find((participant) => participant._id === last.senderId)?.name || 'Member'}: `}</span>}
												<span className={`truncate ${unread ? 'font-medium text-gray-800' : ''}`}>{last ? previewOf(last.content, last.hasAttachments, last.encrypted) : 'No messages yet'}</span>
											</>
										)
									}
									badge={<UnreadBadge count={unread} />}
									pinned={!!chat.pinned}
									muted={!!chat.muted}
									archived={!!chat.archived}
									onClick={() => navigate(`/chats/${chat._id}`)}
									onTogglePin={() => onUpdateSettings(chat._id, { pinned: !chat.pinned })}
									onToggleMute={() => onUpdateSettings(chat._id, { muted: !chat.muted })}
									onToggleArchive={() => onUpdateSettings(chat._id, { archived: !chat.archived })}
								/>
							);
					  })}

				{!loading && shown.length === 0 && (
					<div className='px-6 py-16 text-center'>
						<p className='text-sm text-gray-500'>{q || filter === 'unread' ? 'No chats match' : 'No chats here yet'}</p>
						{!q && filter === 'all' && (
							<button type='button' onClick={onNewChat} className='mt-4 rounded-full bg-[#641368] px-5 py-2 text-sm font-semibold text-white hover:bg-[#7a1a7e]'>
								Start a chat
							</button>
						)}
					</div>
				)}
			</div>
		</aside>
	);
};

export default ChatList;
