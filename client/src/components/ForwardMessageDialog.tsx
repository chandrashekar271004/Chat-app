import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog';
import { api, errorMessage } from '~/lib/api';
import type { ChatSummary, Message } from '~/types';
import { useEncryption } from '~/context/EncryptionContext';
import { makeMessageId } from '~/utils/messages';

const preview = (message: Message) => {
	if (message.content.trim()) return message.content.trim();
	const kind = message.attachments?.[0]?.kind;
	return kind === 'image' ? 'Photo' : kind === 'video' ? 'Video' : kind === 'audio' ? 'Voice message' : 'Attachment';
};

export const ForwardMessageDialog = ({ message, chats, onClose }: { message: Message | null; chats: ChatSummary[]; onClose: () => void }) => {
	const [selected, setSelected] = useState<string[]>([]);
	const [sending, setSending] = useState(false);
	const { encrypt } = useEncryption();
	const targets = chats.filter((chat) => chat._id !== message?.chat);

	useEffect(() => setSelected([]), [message?._id]);

	const toggle = (chatId: string) =>
		setSelected((current) => (current.includes(chatId) ? current.filter((id) => id !== chatId) : [...current, chatId]));

	const forward = async () => {
		if (!message || !selected.length || sending) return;
		setSending(true);
		try {
			const encryptedPayloads = message.encryptedPayload
				? await Promise.all(selected.map(async (chatId) => {
						const target = chats.find((chat) => chat._id === chatId);
						if (!target) throw new Error('A selected chat could not be found.');
						if (message.decryptionError) throw new Error(message.decryptionError);
						const messageId = makeMessageId();
						const encryptedPayload = await encrypt(
							chatId,
							messageId,
							message.content,
							target.participants.map((participant) => participant._id)
						);
						return { chatId, messageId, encryptedPayload };
					}))
				: undefined;
			await api.post(`/messages/${message._id}/forward`, { chatIds: selected, ...(encryptedPayloads ? { encryptedPayloads } : {}) });
			toast.success(`Forwarded to ${selected.length} chat${selected.length === 1 ? '' : 's'}`);
			onClose();
		} catch (error) {
			toast.error(errorMessage(error, 'Could not encrypt or forward message'));
		} finally {
			setSending(false);
		}
	};

	return (
		<Dialog open={!!message} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className='max-h-[85dvh] overflow-y-auto rounded-2xl sm:max-w-md'>
				<div>
					<DialogTitle className='text-lg font-semibold text-[#641368]'>Forward message</DialogTitle>
					{message && <p className='mt-2 line-clamp-2 rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-600'>{preview(message)}</p>}
					<p className='mt-2 text-sm text-gray-500'>Choose one or more chats.</p>
				</div>
				<div className='max-h-64 space-y-1 overflow-y-auto'>
					{targets.map((chat) => (
						<label key={chat._id} className='flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-purple-50'>
							<input type='checkbox' checked={selected.includes(chat._id)} onChange={() => toggle(chat._id)} />
							<span className='truncate text-sm font-medium text-gray-800'>{chat.name || chat.partner?.name || 'Deleted user'}</span>
						</label>
					))}
					{!targets.length && <p className='px-3 py-5 text-center text-sm text-gray-500'>There are no other chats to forward to.</p>}
				</div>
				<div className='flex justify-end gap-2'>
					<Button type='button' variant='outline' onClick={onClose} disabled={sending}>Cancel</Button>
					<Button type='button' onClick={() => void forward()} disabled={!selected.length || sending} className='min-w-24 bg-[#641368] hover:bg-[#7a1a7e]'>
						{sending ? <LoaderCircle className='h-4 w-4 animate-spin' /> : 'Forward'}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
};
