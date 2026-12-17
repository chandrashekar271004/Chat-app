import { useInfiniteQuery } from '@tanstack/react-query';
import { LoaderCircle, Star } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog';
import { api, errorMessage } from '~/lib/api';
import type { ChatSummary, Message } from '~/types';
import { formatClock } from '~/utils/format';
import { useEncryption } from '~/context/EncryptionContext';

interface StarredPage {
	messages: Message[];
	hasMore: boolean;
}

const preview = (message: Message) => {
	if (message.content.trim()) return message.content.trim();
	const kind = message.attachments?.[0]?.kind;
	return kind === 'image' ? 'Photo' : kind === 'video' ? 'Video' : kind === 'audio' ? 'Voice message' : 'Attachment';
};

export const StarredMessagesDialog = ({
	chats,
	onClose,
	onOpenMessage,
}: {
	chats: ChatSummary[];
	onClose: () => void;
	onOpenMessage: (message: Message) => void;
}) => {
	const { decrypt } = useEncryption();
	const query = useInfiniteQuery({
		queryKey: ['starred'],
		initialPageParam: undefined as string | undefined,
		queryFn: async ({ pageParam }) => {
			const { data } = await api.get<StarredPage>('/messages/starred', {
				params: pageParam ? { limit: 50, before: pageParam } : { limit: 50 },
			});
			return { ...data, messages: await Promise.all((data.messages || []).map(decrypt)) };
		},
		getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.messages[lastPage.messages.length - 1]?._id : undefined),
	});
	const messages = query.data?.pages.flatMap((page) => page.messages) ?? [];

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className='max-h-[85dvh] overflow-y-auto rounded-2xl sm:max-w-lg'>
				<DialogTitle className='flex items-center gap-2 text-lg font-semibold text-[#641368]'>
					<Star className='h-5 w-5' />
					Starred messages
				</DialogTitle>
				<div className='max-h-[60dvh] min-h-24 overflow-y-auto'>
					{query.isLoading && <div className='flex justify-center py-8'><LoaderCircle className='h-5 w-5 animate-spin text-[#641368]' /></div>}
					{query.isError && <p className='py-6 text-center text-sm text-red-600'>{errorMessage(query.error, 'Could not load starred messages')}</p>}
					{!query.isLoading && !query.isError && messages.length === 0 && <p className='py-8 text-center text-sm text-gray-500'>No starred messages yet.</p>}
					{messages.map((message) => {
						const chat = chats.find((item) => item._id === message.chat);
						return (
							<button
								key={message._id}
								type='button'
								onClick={() => onOpenMessage(message)}
								className='block w-full border-b px-3 py-3 text-left last:border-0 hover:bg-purple-50'
							>
								<span className='mb-1 flex items-center justify-between gap-2 text-xs text-gray-500'>
									<span className='truncate font-medium text-[#641368]'>{chat?.name || chat?.partner?.name || 'Chat'}</span>
									<span className='shrink-0'>{formatClock(message.createdAt)}</span>
								</span>
								<span className='line-clamp-2 block text-sm text-gray-800'>{preview(message)}</span>
							</button>
						);
					})}
					{query.hasNextPage && (
						<Button type='button' variant='ghost' className='w-full' disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
							{query.isFetchingNextPage && <LoaderCircle className='h-4 w-4 animate-spin' />}
							Load more
						</Button>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
};
