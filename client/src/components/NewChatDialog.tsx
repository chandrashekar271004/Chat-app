import { useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Search, UsersRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog';
import { INBOX_KEY } from '~/hooks/useChatInbox';
import { api, errorMessage, fileUrl } from '~/lib/api';
import type { ChatSummary, User } from '~/types';

/** Find a person by name (or exact email) and open a chat with them */
export const NewChatDialog = ({ onClose }: { onClose: () => void }) => {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [search, setSearch] = useState('');
	const [people, setPeople] = useState<User[]>([]);
	const [loading, setLoading] = useState(true);
	const [opening, setOpening] = useState<string | null>(null);
	const [groupMode, setGroupMode] = useState(false);
	const [groupName, setGroupName] = useState('');
	const [selectedIds, setSelectedIds] = useState<string[]>([]);

	// search as you type, after a short pause
	useEffect(() => {
		setLoading(true);
		const t = setTimeout(() => {
			api
				.get('/users', { params: { search } })
				.then(({ data }) => setPeople(data.users))
				.catch((err) => toast.error(errorMessage(err)))
				.finally(() => setLoading(false));
		}, 250);
		return () => clearTimeout(t);
	}, [search]);

	const open = async (person: User) => {
		setOpening(person._id);
		try {
			const { data } = await api.post('/chats', { userId: person._id });
			const chat = data.chat as ChatSummary;
			queryClient.setQueryData<ChatSummary[]>(INBOX_KEY, (prev = []) => (prev.some((c) => c._id === chat._id) ? prev : [{ ...chat, unreadCount: 0 }, ...prev]));
			navigate(`/chats/${chat._id}`);
			onClose();
		} catch (err) {
			toast.error(errorMessage(err));
			setOpening(null);
		}
	};

	const createGroup = async () => {
		if (!groupName.trim() || selectedIds.length < 2 || opening) return;
		setOpening('group');
		try {
			const { data } = await api.post('/chats/group', { name: groupName.trim(), memberIds: selectedIds });
			const chat = data.chat as ChatSummary;
			queryClient.setQueryData<ChatSummary[]>(INBOX_KEY, (prev = []) => (prev.some((c) => c._id === chat._id) ? prev : [{ ...chat, unreadCount: 0 }, ...prev]));
			navigate(`/chats/${chat._id}`);
			onClose();
		} catch (err) {
			toast.error(errorMessage(err, 'Could not create group'));
			setOpening(null);
		}
	};

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className='flex max-h-[80dvh] flex-col gap-0 overflow-hidden rounded-2xl border-purple-100 p-0 sm:max-w-md'>
				<div className='flex items-center px-5 pb-2 pt-5'>
					<DialogTitle className='flex-1 text-xl font-bold text-[#641368]'>{groupMode ? 'Create a group' : 'New chat'}</DialogTitle>
					<button type='button' onClick={() => { setGroupMode((mode) => !mode); setSelectedIds([]); }} className='flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-medium text-[#641368] hover:bg-purple-50'>
						<UsersRound size={16} /> {groupMode ? 'One-to-one' : 'New group'}
					</button>
				</div>
				{groupMode && (
					<div className='px-4 pb-2'>
						<input value={groupName} onChange={(event) => setGroupName(event.target.value)} maxLength={60} placeholder='Group name' aria-label='Group name' className='h-10 w-full rounded-lg border border-gray-200 px-3 text-sm outline-none focus:border-purple-400 focus:ring-2 focus:ring-purple-100' />
					</div>
				)}
				<div className='px-4 pb-2'>
					<label className='flex h-10 items-center gap-3 rounded-full bg-gray-100 px-4 text-gray-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-purple-200'>
						<Search size={18} />
						<input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder='Search by name or exact email' aria-label='Search people' className='min-w-0 flex-1 bg-transparent text-[15px] text-gray-900 outline-none placeholder:text-gray-500' />
					</label>
				</div>
				<ul className='min-h-[120px] flex-1 overflow-y-auto pb-2 [scrollbar-width:thin]'>
					{loading ? (
						<li className='flex justify-center py-8'>
							<Loader2 className='animate-spin text-purple-500' />
						</li>
					) : people.length === 0 ? (
						<li className='px-6 py-8 text-center text-sm text-gray-500'>Nobody found</li>
					) : (
						people.map((p) => (
							<li key={p._id}>
								<button type='button' disabled={!!opening} aria-pressed={groupMode ? selectedIds.includes(p._id) : undefined} onClick={() => groupMode ? setSelectedIds((ids) => ids.includes(p._id) ? ids.filter((id) => id !== p._id) : [...ids, p._id]) : void open(p)} className='flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50 disabled:opacity-60'>
									<img src={p.avatarUrl ? fileUrl(p.avatarUrl) : '/assets/person.jpg'} alt={p.name} className='h-12 w-12 shrink-0 rounded-full object-cover' />
									<span className='min-w-0 flex-1'>
										<span className='block truncate text-[16px] font-medium capitalize text-gray-900'>{p.name}</span>
										<span className='block truncate text-sm text-gray-500'>{p.about}</span>
									</span>
									{opening === p._id ? <Loader2 size={18} className='animate-spin text-purple-500' /> : groupMode && selectedIds.includes(p._id) && <Check size={18} className='text-purple-600' />}
								</button>
							</li>
						))
					)}
				</ul>
				{groupMode && (
					<div className='flex items-center justify-between gap-3 border-t border-gray-100 px-4 py-3'>
						<span className='text-sm text-gray-500'>{selectedIds.length} selected (choose at least 2)</span>
						<button type='button' disabled={!groupName.trim() || selectedIds.length < 2 || !!opening} onClick={() => void createGroup()} className='flex min-w-32 items-center justify-center gap-2 rounded-full bg-[#641368] px-4 py-2 text-sm font-semibold text-white hover:bg-[#7a1a7e] disabled:opacity-50'>
							{opening === 'group' && <Loader2 size={16} className='animate-spin' />} Create group
						</button>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
};
