import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Search, UserPlus, UsersRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '~/context/AuthContext';
import { INBOX_KEY } from '~/hooks/useChatInbox';
import { api, errorMessage } from '~/lib/api';
import type { ChatSummary, User } from '~/types';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog';

export const GroupChatDialog = ({ chat, onClose }: { chat: ChatSummary; onClose: () => void }) => {
	const { user } = useAuth();
	const queryClient = useQueryClient();
	const [name, setName] = useState(chat.name || '');
	const [search, setSearch] = useState('');
	const [people, setPeople] = useState<User[]>([]);
	const [loading, setLoading] = useState(false);
	const [busy, setBusy] = useState(false);
	const isAdmin = !!user && chat.admins.includes(user._id);

	useEffect(() => {
		if (!isAdmin || !search.trim()) {
			setPeople([]);
			setLoading(false);
			return;
		}
		setLoading(true);
		const timer = setTimeout(() => {
			api.get('/users', { params: { search } })
				.then(({ data }) => setPeople(data.users as User[]))
				.catch((error) => toast.error(errorMessage(error, 'Could not search people')))
				.finally(() => setLoading(false));
		}, 250);
		return () => clearTimeout(timer);
	}, [isAdmin, search]);

	const runAction = async (action: string, extra: Record<string, string> = {}) => {
		if (busy) return;
		setBusy(true);
		try {
			await api.patch(`/chats/${chat._id}/group`, { action, ...extra });
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: INBOX_KEY }),
				queryClient.invalidateQueries({ queryKey: ['chat', chat._id] }),
			]);
			if (action === 'leave') onClose();
			else toast.success(action === 'rename' ? 'Group name updated' : 'Group updated');
		} catch (error) {
			toast.error(errorMessage(error, 'Could not update group'));
		} finally {
			setBusy(false);
		}
	};

	const memberIds = new Set(chat.participants.map((participant) => participant._id));
	const candidates = people.filter((person) => !memberIds.has(person._id));

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className='max-h-[85dvh] overflow-y-auto rounded-2xl sm:max-w-md'>
				<DialogTitle className='flex items-center gap-2 text-lg font-semibold text-[#641368]'>
					<UsersRound size={20} /> Group details
				</DialogTitle>
				{isAdmin ? (
					<div className='flex gap-2'>
						<input aria-label='Group name' maxLength={60} value={name} onChange={(event) => setName(event.target.value)} className='h-10 min-w-0 flex-1 rounded-lg border px-3 text-sm outline-none focus:border-purple-400' />
						<Button type='button' disabled={busy || !name.trim() || name.trim() === chat.name} onClick={() => void runAction('rename', { name: name.trim() })}>Save</Button>
					</div>
				) : (
					<p className='text-sm font-medium text-gray-800'>{chat.name}</p>
				)}
				<p className='text-sm text-gray-500'>{chat.participants.length} members</p>
				<ul className='max-h-52 space-y-1 overflow-y-auto rounded-lg border border-gray-100 p-2'>
					{chat.participants.map((participant) => {
						const admin = chat.admins.includes(participant._id);
						const self = participant._id === user?._id;
						return (
							<li key={participant._id} className='flex items-center gap-2 rounded-md px-2 py-2'>
								<span className='min-w-0 flex-1 truncate text-sm text-gray-800'>{participant.name}{self ? ' (you)' : ''}</span>
								{admin && <span className='text-xs font-medium text-purple-700'>Admin</span>}
								{isAdmin && !self && (
									<>
										<button type='button' disabled={busy} onClick={() => void runAction(admin ? 'demote' : 'promote', { memberId: participant._id })} className='text-xs text-gray-600 hover:text-[#641368] disabled:opacity-50'>
											{admin ? 'Remove admin' : 'Make admin'}
										</button>
										<button type='button' disabled={busy || chat.participants.length <= 1 || (admin && chat.admins.length <= 1)} onClick={() => void runAction('remove', { memberId: participant._id })} className='text-xs text-red-600 hover:text-red-700 disabled:opacity-40'>
											Remove
										</button>
									</>
								)}
							</li>
						);
					})}
				</ul>
				{isAdmin && (
					<div className='space-y-2'>
						<label className='flex h-10 items-center gap-2 rounded-lg border px-3 text-gray-500 focus-within:border-purple-400'>
							<Search size={17} />
							<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder='Add people by name or email' aria-label='Search members to add' className='min-w-0 flex-1 bg-transparent text-sm outline-none' />
						</label>
						{loading && <div className='flex justify-center py-2'><LoaderCircle className='h-4 w-4 animate-spin text-purple-500' /></div>}
						{candidates.map((person) => (
							<button key={person._id} type='button' disabled={busy || chat.participants.length >= 100} onClick={() => void runAction('add', { memberId: person._id })} className='flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-purple-50 disabled:opacity-50'>
								<UserPlus size={16} className='text-[#641368]' /> <span className='min-w-0 flex-1 truncate'>{person.name}</span>
							</button>
						))}
					</div>
				)}
				<div className='flex justify-end gap-2 border-t pt-3'>
					<Button type='button' variant='outline' disabled={busy || chat.participants.length <= 1} onClick={() => void runAction('leave')}>Leave group</Button>
					<Button type='button' variant='outline' onClick={onClose}>Close</Button>
				</div>
				{busy && <p className='sr-only' role='status'>Updating group</p>}
			</DialogContent>
		</Dialog>
	);
};
