import { ArrowDown, Check, CheckCheck, Clock, Forward, Info, LoaderCircle, MoreHorizontal, Pencil, Reply, Search, Smile, Star, StarOff, Trash2, UsersRound } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MdArrowBack, MdAttachFile, MdDelete, MdFileCopy, MdImage, MdMic, MdPause, MdSend, MdVideocam } from 'react-icons/md';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '~/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '~/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '~/components/ui/dropdown-menu';
import { Skeleton } from '~/components/ui/skeleton';
import { ChatComposer, composerActionClass, composerIconClass } from '~/components/chat-composer';
import { EmojiPicker } from '~/components/EmojiPicker';
import { ChatSearchPanel } from '~/components/ChatSearchPanel';
import { ImagePreviewDialog } from '~/components/ImagePreviewDialog';
import { ForwardMessageDialog } from '~/components/ForwardMessageDialog';
import { GroupChatDialog } from '~/components/GroupChatDialog';
import LinkifiedText from '~/components/LinkifiedText';
import RenderAttachment from '~/components/RenderAttachment';
import { useAuth } from '~/context/AuthContext';
import { useSocket, useSocketEvent } from '~/context/SocketContext';
import { useConversation } from '~/hooks/useConversation';
import { fileUrl } from '~/lib/api';
import type { ChatSummary, Message, MessageReply } from '~/types';
import { fileFormat } from '~/utils/files';
import { formatClock, formatLastSeen } from '~/utils/format';

const MAX_STAGED = 5;
const DELETE_EVERYONE_WINDOW_MS = 15 * 60 * 1000;
const personPic = '/assets/person.jpg';
interface HoldPress {
	pointerId: number;
	startX: number;
	released: boolean;
	cancelled: boolean;
}

const reactionOptions = [
	{ emoji: '👍', label: 'thumbs up' },
	{ emoji: '❤️', label: 'heart' },
	{ emoji: '😂', label: 'laugh' },
	{ emoji: '😮', label: 'surprised' },
	{ emoji: '😢', label: 'sad' },
	{ emoji: '🙏', label: 'thanks' },
];

const replyPreviewText = (message: MessageReply) => {
	if (message.deleted) return 'Message deleted';
	if (message.content.trim()) return message.content.trim();
	const kind = message.attachments?.[0]?.kind;
	return kind === 'image' ? 'Photo' : kind === 'video' ? 'Video' : kind === 'audio' ? 'Voice message' : 'Attachment';
};
const isSystemMessage = (message: Message) => message.type === 'system';
const systemMessageText = (message: Message, participantName: (id: string) => string) => {
	const event = message.systemEvent;
	if (!event) return message.content;
	const actor = event.actorId ? participantName(event.actorId) : 'A member';
	const target = event.targetId ? participantName(event.targetId) : 'a member';
	if (event.action === 'created') return `${actor} created the group`;
	if (event.action === 'renamed') return `${actor} renamed the group`;
	if (event.action === 'added') return `${actor} added ${target}`;
	if (event.action === 'removed') return `${actor} removed ${target}`;
	if (event.action === 'left') return `${actor} left the group`;
	if (event.action === 'promoted') return `${actor} made ${target} an admin`;
	return `${actor} removed ${target} as an admin`;
};

/** One open chat: header, messages, typing bar, and the message box with attachments and voice notes */
export const ConversationView = ({ chat, chats }: { chat: ChatSummary; chats: ChatSummary[] }) => {
	const navigate = useNavigate();
	const [searchParams, setSearchParams] = useSearchParams();
	const { user } = useAuth();
	const { connected, onlineUsers } = useSocket();
	const { messages, uploads, loading, loadingOlder, hasMore, error, partnerTyping, send, sendFiles, retry, setReaction, setStarred, deleteMessage, editMessage, notifyTyping, loadOlder, loadUntilMessage } = useConversation(chat._id, chat.participants.map((participant) => participant._id));
	const bottomRef = useRef<HTMLDivElement>(null);
	const stickToBottom = useRef(true);
	const countedIncomingMessages = useRef(new Set<string>());
	const olderScrollRestore = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
	const messageInputRef = useRef<HTMLTextAreaElement>(null);
	const imageRef = useRef<HTMLInputElement>(null);
	const fileRef = useRef<HTMLInputElement>(null);
	const videoRef = useRef<HTMLInputElement>(null);
	const [newMessage, setNewMessage] = useState('');
	const [newMessagesCount, setNewMessagesCount] = useState(0);
	const [replyTo, setReplyTo] = useState<MessageReply | null>(null);
	const [reactionPickerMessageId, setReactionPickerMessageId] = useState<string | null>(null);
	const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
	const [editedContent, setEditedContent] = useState('');
	const [searchOpen, setSearchOpen] = useState(false);
	const [jumpTargetId, setJumpTargetId] = useState<string | null>(null);
	const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
	const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
	const [imagePreviewFiles, setImagePreviewFiles] = useState<File[]>([]);
	const [forwardingMessage, setForwardingMessage] = useState<Message | null>(null);
	const [groupDetailsOpen, setGroupDetailsOpen] = useState(false);
	const jumpHighlightTimer = useRef<ReturnType<typeof setTimeout>>();
	const replyToRef = useRef<MessageReply | null>(null);
	replyToRef.current = replyTo;
	const partner = chat.partner;
	const isGroup = chat.type === 'group';
	const [partnerLastSeenAt, setPartnerLastSeenAt] = useState<string | null>(partner?.lastSeenAt ?? null);
	const online = !!partner && (connected ? onlineUsers.has(partner._id) : !!partner.online);
	const participantName = (id: string) => id === user?._id ? 'You' : chat.participants.find((participant) => participant._id === id)?.name || 'Member';
	const groupOnlineCount = chat.participants.filter((participant) => participant._id !== user?._id && (connected ? onlineUsers.has(participant._id) : !!participant.online)).length;

	useEffect(() => {
		setPartnerLastSeenAt(partner?.lastSeenAt ?? null);
	}, [partner?.lastSeenAt]);

	useSocketEvent<{ userId: string; online: boolean; lastSeenAt?: string }>('isOnline', ({ userId, online: isOnline, lastSeenAt }) => {
		if (userId !== partner?._id) return;
		setPartnerLastSeenAt(isOnline ? null : lastSeenAt ?? null);
	});

	const clearNewMessages = () => {
		countedIncomingMessages.current.clear();
		setNewMessagesCount(0);
	};

	const clearReply = () => {
		replyToRef.current = null;
		setReplyTo(null);
	};

	const startEdit = (message: Message) => {
		setEditingMessageId(message._id);
		setEditedContent(message.content);
		setReactionPickerMessageId(null);
	};

	const cancelEdit = () => {
		setEditingMessageId(null);
		setEditedContent('');
	};

	const saveEdit = async (messageId: string) => {
		if (!editedContent.trim()) return toast.error('Message text cannot be empty');
		if (await editMessage(messageId, editedContent)) cancelEdit();
	};

	const jumpToSearchResult = async (message: Message) => {
		setSearchOpen(false);
		if (!(await loadUntilMessage(message._id))) {
			toast.error('That search result is no longer available');
			return;
		}
		setJumpTargetId(message._id);
	};

	const starredTargetId = searchParams.get('message');
	useEffect(() => {
		if (!starredTargetId || loading) return;
		let active = true;
		const openStarredMessage = async () => {
			try {
				const found = await loadUntilMessage(starredTargetId);
				if (!active) return;
				if (found) setJumpTargetId(starredTargetId);
				else toast.error('The starred message could not be found in this chat.');
			} catch (error) {
				if (active) {
					console.error('Could not open a starred message', error);
					toast.error('Could not open the starred message.');
				}
			} finally {
				if (active) {
					const nextParams = new URLSearchParams(searchParams);
					nextParams.delete('message');
					setSearchParams(nextParams, { replace: true });
				}
			}
		};
		void openStarredMessage();
		return () => {
			active = false;
		};
	}, [starredTargetId, loading, loadUntilMessage, searchParams, setSearchParams]);

	const startReply = (message: Message) => {
		const selected = { _id: message._id, sender: message.sender, content: message.content, attachments: message.attachments };
		replyToRef.current = selected;
		setReplyTo(selected);
		messageInputRef.current?.focus();
	};

	useSocketEvent<Message>('newMessageReceived', (msg) => {
		if (msg.chat !== chat._id || msg.sender === user?._id || stickToBottom.current || countedIncomingMessages.current.has(msg._id) || messages.some((message) => message._id === msg._id)) return;
		countedIncomingMessages.current.add(msg._id);
		setNewMessagesCount((count) => count + 1);
	});

	useEffect(() => {
		stickToBottom.current = true;
		clearNewMessages();
		setEditingMessageId(null);
		setEditedContent('');
		setSearchOpen(false);
		setJumpTargetId(null);
		setHighlightedMessageId(null);
		clearTimeout(jumpHighlightTimer.current);
	}, [chat._id]);

	// Follow new messages, unless the reader scrolled up (their own messages always scroll down)
	useLayoutEffect(() => {
		const el = bottomRef.current;
		if (!el) return;
		const last = messages[messages.length - 1];
		if (stickToBottom.current || last?.sender === user?._id) {
			el.scrollTop = el.scrollHeight;
			if (last?.sender === user?._id) clearNewMessages();
		}
	}, [messages, uploads, partnerTyping, loading, user?._id]);

	useLayoutEffect(() => {
		const el = bottomRef.current;
		const restore = olderScrollRestore.current;
		if (!el || !restore || loadingOlder) return;
		el.scrollTop = restore.scrollTop + (el.scrollHeight - restore.scrollHeight);
		olderScrollRestore.current = null;
	}, [messages, loadingOlder]);

	useLayoutEffect(() => {
		if (!jumpTargetId) return;
		const target = document.getElementById(`message-${jumpTargetId}`);
		if (!target) return;
		target.scrollIntoView({ behavior: 'smooth', block: 'center' });
		setHighlightedMessageId(jumpTargetId);
		clearTimeout(jumpHighlightTimer.current);
		jumpHighlightTimer.current = setTimeout(() => setHighlightedMessageId(null), 1800);
		setJumpTargetId(null);
	}, [messages, jumpTargetId]);

	useEffect(() => () => clearTimeout(jumpHighlightTimer.current), []);

	// ---- Voice notes ----
	// Recorded in the browser's own format (WebM in Chrome, MP4 in Safari) and named so, so it plays everywhere.
	const [recording, setRecording] = useState(false);
	const [recordingPaused, setRecordingPaused] = useState(false);
	const [recordingSeconds, setRecordingSeconds] = useState(0);
	const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(null);
	const [audioUrl, setAudioUrl] = useState<string | null>(null);
	const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
	const [isOpen, setIsOpen] = useState(false);
	const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const recordedChunksRef = useRef<Blob[]>([]);
	const sendWhenStoppedRef = useRef(false);
	const mediaStreamRef = useRef<MediaStream | null>(null);
	const mediaRecorderRef = useRef<MediaRecorder | null>(null);
	const recordingActiveRef = useRef(false);
	const recordingStartPendingRef = useRef(false);
	const holdPressRef = useRef<HoldPress | null>(null);
	const suppressNextMicClickRef = useRef(false);
	const [holdCancelled, setHoldCancelled] = useState(false);
	const onOpen = () => setIsOpen(true);
	const onClose = () => setIsOpen(false);

	const releaseMicrophone = () => {
		mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
		mediaStreamRef.current = null;
	};

	const startRecording = async (holdPress?: HoldPress) => {
		if (recordingStartPendingRef.current || recordingActiveRef.current) return;
		recordingStartPendingRef.current = true;
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			mediaStreamRef.current = stream;
			if (holdPress?.cancelled) {
				releaseMicrophone();
				if (holdPressRef.current === holdPress) holdPressRef.current = null;
				setHoldCancelled(false);
				return;
			}
			const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
			const mimeType = preferred.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(type));
			const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
			recordedChunksRef.current = [];
			sendWhenStoppedRef.current = false;
			recorder.ondataavailable = (e) => {
				if (e.data && e.data.size > 0) recordedChunksRef.current.push(e.data);
			};
			recorder.onstop = () => {
				mediaRecorderRef.current = null;
				recordingActiveRef.current = false;
				releaseMicrophone();
				const type = (recorder.mimeType || 'audio/webm').split(';')[0];
				const blob = new Blob(recordedChunksRef.current, { type });
				recordedChunksRef.current = [];
				const sendNow = sendWhenStoppedRef.current;
				sendWhenStoppedRef.current = false;
				if (blob.size === 0) return;
				if (sendNow) {
					const replyToId = replyToRef.current?._id;
					sendFiles(blob, 'audio', replyToId);
					clearReply();
					return;
				}
				setAudioBlob(blob);
				setAudioUrl(URL.createObjectURL(blob));
				onOpen();
			};
			mediaRecorderRef.current = recorder;
			setMediaRecorder(recorder);
			recorder.start();
			recordingActiveRef.current = true;
			setRecording(true);
			setRecordingSeconds(0);
			recordingIntervalRef.current = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
			if (holdPress?.released && holdPressRef.current === holdPress) finishHoldRecording(holdPress);
		} catch (error) {
			console.error('Error accessing microphone:', error);
			releaseMicrophone();
			recordingActiveRef.current = false;
			setRecording(false);
			if (holdPressRef.current === holdPress) holdPressRef.current = null;
			setHoldCancelled(false);
			toast.error('Error accessing microphone');
		} finally {
			recordingStartPendingRef.current = false;
		}
	};

	const startRecordingTimer = () => {
		if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
		recordingIntervalRef.current = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
	};

	const togglePauseRecording = () => {
		if (!mediaRecorder) return;
		if (mediaRecorder.state === 'recording') {
			mediaRecorder.pause();
			if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
			setRecordingPaused(true);
		} else if (mediaRecorder.state === 'paused') {
			mediaRecorder.resume();
			startRecordingTimer();
			setRecordingPaused(false);
		}
	};

	// Stops recording. send: send it straight away (the Send button while recording), else show the preview
	const stopRecording = (sendNow = false) => {
		setRecordingPaused(false);
		sendWhenStoppedRef.current = sendNow;
		const recorder = mediaRecorderRef.current;
		if (recorder && recorder.state !== 'inactive') recorder.stop();
		else {
			sendWhenStoppedRef.current = false;
			recordingActiveRef.current = false;
			releaseMicrophone();
		}
		setRecording(false);
		if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
	};

	// Discard the recording (while recording, or from the preview)
	const cancelRecording = () => {
		recordedChunksRef.current = [];
		sendWhenStoppedRef.current = false;
		holdPressRef.current = null;
		setHoldCancelled(false);
		const recorder = mediaRecorderRef.current;
		if (recorder && recorder.state !== 'inactive') {
			recorder.onstop = () => {
				mediaRecorderRef.current = null;
				recordingActiveRef.current = false;
				releaseMicrophone();
			};
			recorder.stop();
		} else {
			mediaRecorderRef.current = null;
			recordingActiveRef.current = false;
			releaseMicrophone();
		}
		setAudioUrl(null);
		setAudioBlob(null);
		setRecording(false);
		setRecordingPaused(false);
		setRecordingSeconds(0);
		if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
		onClose();
	};

	const finishHoldRecording = (holdPress: HoldPress) => {
		if (holdPressRef.current !== holdPress) return;
		holdPressRef.current = null;
		setHoldCancelled(false);
		if (holdPress.cancelled) cancelRecording();
		else stopRecording(false);
	};

	const handleHoldPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
		if (event.pointerType === 'mouse') return;
		event.preventDefault();
		const holdPress: HoldPress = {
			pointerId: event.pointerId,
			startX: event.clientX,
			released: false,
			cancelled: false,
		};
		holdPressRef.current = holdPress;
		suppressNextMicClickRef.current = true;
		setHoldCancelled(false);
		event.currentTarget.setPointerCapture(event.pointerId);
		void startRecording(holdPress);
	};

	const handleHoldPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
		const holdPress = holdPressRef.current;
		if (!holdPress || holdPress.pointerId !== event.pointerId || holdPress.cancelled) return;
		if (holdPress.startX - event.clientX >= 72) {
			holdPress.cancelled = true;
			setHoldCancelled(true);
		}
	};

	const handleHoldPointerEnd = (event: React.PointerEvent<HTMLButtonElement>, cancelled = false) => {
		const holdPress = holdPressRef.current;
		if (!holdPress) {
			if (suppressNextMicClickRef.current) {
				setTimeout(() => {
					suppressNextMicClickRef.current = false;
				}, 0);
			}
			return;
		}
		if (holdPress.pointerId !== event.pointerId) return;
		event.preventDefault();
		holdPress.released = true;
		if (cancelled) {
			holdPress.cancelled = true;
			setHoldCancelled(true);
		}
		if (recordingActiveRef.current) finishHoldRecording(holdPress);
		setTimeout(() => {
			suppressNextMicClickRef.current = false;
		}, 0);
	};

	const handleMicClick = () => {
		if (suppressNextMicClickRef.current) {
			suppressNextMicClickRef.current = false;
			return;
		}
		void startRecording();
	};

	const sendAudioMessage = () => {
		if (!audioBlob) return;
		onClose();
		const replyToId = replyToRef.current?._id;
		sendFiles(audioBlob, 'audio', replyToId);
		clearReply();
		setAudioUrl(null);
	};

	useEffect(() => {
		if (!audioUrl) return;
		return () => URL.revokeObjectURL(audioUrl);
	}, [audioUrl]);

	// Stop the microphone and discard an unfinished recording if the chat closes.
	useEffect(() => () => {
		sendWhenStoppedRef.current = false;
		recordedChunksRef.current = [];
		const recorder = mediaRecorderRef.current;
		if (recorder && recorder.state !== 'inactive') {
			recorder.onstop = () => {
				mediaRecorderRef.current = null;
				recordingActiveRef.current = false;
				releaseMicrophone();
			};
			recorder.stop();
		}
		if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
		releaseMicrophone();
	}, []);

	// ---- Files: picked from the menu (sent at once) or pasted (staged until Send) ----
	const [stagedFiles, setStagedFiles] = useState<{ id: string; file: File; preview: string | null }[]>([]);

	const fileChangeHandler = (e: React.ChangeEvent<HTMLInputElement>, key: string) => {
		const files = e.target?.files ? Array.from(e.target.files) : [];
		e.target.value = '';
		if (!files.length) return;
		if (key === 'Images') {
			if (files.length > MAX_STAGED) {
				toast.info(`You can select up to ${MAX_STAGED} images at a time.`);
				return;
			}
			setImagePreviewFiles(files);
			setImagePreviewOpen(true);
			return;
		}
		sendFiles(files, key, replyTo?._id);
		clearReply();
	};

	const sendImagePreview = (files: File[], caption: string) => {
		void sendFiles(files, 'Images', replyToRef.current?._id, caption);
		setImagePreviewFiles([]);
		setImagePreviewOpen(false);
		clearReply();
	};

	const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
		const files = Array.from(e.clipboardData?.files || []);
		if (files.length === 0) return;
		e.preventDefault();
		const room = Math.max(0, MAX_STAGED - stagedFiles.length);
		if (files.length > room) toast.info(`You can send up to ${MAX_STAGED} files at a time.`);
		const added = files.slice(0, room).map((file) => ({
			id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
			file,
			preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
		}));
		if (added.length) setStagedFiles((prev) => [...prev, ...added]);
		messageInputRef.current?.focus();
	};

	const removeStagedFile = (id: string) => {
		const gone = stagedFiles.find((f) => f.id === id);
		if (gone?.preview) URL.revokeObjectURL(gone.preview);
		setStagedFiles((prev) => prev.filter((f) => f.id !== id));
	};

	const sendStagedFiles = (replyToId?: string) => {
		if (stagedFiles.length === 0) return false;
		const files = stagedFiles.map((f) => f.file);
		stagedFiles.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
		setStagedFiles([]);
		const images = files.filter((f) => f.type.startsWith('image/'));
		const videos = files.filter((f) => f.type.startsWith('video/'));
		const others = files.filter((f) => !f.type.startsWith('image/') && !f.type.startsWith('video/'));
		if (images.length) sendFiles(images, 'Images', replyToId);
		if (videos.length) sendFiles(videos, 'Videos', replyToId);
		if (others.length) sendFiles(others, 'Files', replyToId);
		return true;
	};

	const handleEnterSend = () => {
		const content = newMessage.trim();
		const sentFiles = sendStagedFiles(replyTo?._id);
		if (content) {
			send(newMessage, replyTo);
			setNewMessage('');
			messageInputRef.current?.focus();
		}
		if (sentFiles || content) clearReply();
	};

	const insertEmoji = (emoji: string) => {
		const textarea = messageInputRef.current;
		if (!textarea) return;
		const start = textarea.selectionStart ?? newMessage.length;
		const end = textarea.selectionEnd ?? start;
		const nextMessage = `${newMessage.slice(0, start)}${emoji}${newMessage.slice(end)}`;
		const caret = start + emoji.length;
		setNewMessage(nextMessage);
		if (nextMessage.trim()) notifyTyping();
		requestAnimationFrame(() => {
			textarea.focus();
			textarea.setSelectionRange(caret, caret);
		});
	};

	return (
		<div className='flex h-[100dvh] min-h-0 w-full flex-col overflow-hidden bg-gray-50 md:h-full'>
			{/* Header */}
			<div className='sticky top-0 z-20 flex flex-shrink-0 items-center justify-between border-b bg-white px-4 py-3 shadow-sm'>
				<div className='flex min-w-0 flex-1 items-center gap-3'>
					<Button variant='ghost' size='icon' className='-ml-2 text-gray-600 md:hidden' aria-label='Back to chats' onClick={() => navigate('/chats')}>
						<MdArrowBack size={24} />
					</Button>
					<div className='flex min-w-0 flex-1 items-center gap-3 text-left'>
							{isGroup ? (
								<div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-purple-100 text-[#641368]'><UsersRound size={20} /></div>
							) : (
								<img
									className='h-10 w-10 flex-shrink-0 rounded-full object-cover'
									src={partner?.avatarUrl ? fileUrl(partner.avatarUrl) : personPic}
									onError={(e) => {
										e.currentTarget.src = personPic;
									}}
									alt='profile'
								/>
							)}
						<div className='flex min-w-0 flex-1 flex-col'>
								<span className='truncate font-semibold text-gray-900'>{chat.name || partner?.name || 'Deleted user'}</span>
								<span className='h-4 truncate text-xs text-gray-500'>{partnerTyping ? <span className='font-medium text-green-600'>{isGroup ? 'A member is typing…' : 'typing…'}</span> : isGroup ? `${chat.participants.length} members${groupOnlineCount ? ` · ${groupOnlineCount} online` : ''}` : online ? 'Online' : formatLastSeen(partnerLastSeenAt)}</span>
						</div>
					</div>
				</div>
					{isGroup && <Button variant='ghost' size='icon' aria-label='Group details' title='Group details' onClick={() => setGroupDetailsOpen(true)}><Info className='h-5 w-5' /></Button>}
				<Button
					variant='ghost'
					size='icon'
					aria-label='Search messages'
					aria-expanded={searchOpen}
					title='Search messages'
					onClick={() => setSearchOpen((open) => !open)}
				>
					<Search className='h-5 w-5' />
				</Button>
				{searchOpen && <ChatSearchPanel chatId={chat._id} onSelect={(message) => void jumpToSearchResult(message)} onClose={() => setSearchOpen(false)} />}
			</div>

			<div className='relative min-h-0 flex-1'>
				<div
					className='h-full min-h-0 space-y-4 overflow-y-auto overflow-x-hidden bg-gray-50 p-4'
					ref={bottomRef}
					onScroll={(e) => {
						const el = e.currentTarget;
						const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
						stickToBottom.current = atBottom;
						if (atBottom) clearNewMessages();
						if (el.scrollTop < 40 && hasMore && !loading && !loadingOlder) {
							olderScrollRestore.current = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
							void loadOlder();
						}
					}}
					style={{ scrollbarWidth: 'thin', scrollbarColor: '#641368 #f3e8ff' }}
				>
				<style
					dangerouslySetInnerHTML={{
						__html: `
            div::-webkit-scrollbar {
                width: 6px;
            }
            div::-webkit-scrollbar-track {
                background: #f3e8ff;
            }
            div::-webkit-scrollbar-thumb {
                background: #641368;
                border-radius: 10px;
            }
            div::-webkit-scrollbar-thumb:hover {
                background: #7a1a7e;
            }
          `,
					}}
				/>
				{loadingOlder && (
					<div className='flex items-center justify-center py-2 text-xs text-gray-500' role='status'>
						<LoaderCircle className='mr-2 h-4 w-4 animate-spin text-[#641368]' />
						Loading older messages…
					</div>
				)}
				{!loading ? (
					<>
						{error && <p className='mx-auto w-fit rounded-lg bg-white px-4 py-2 text-sm text-red-600 shadow-sm'>{error}</p>}
						{!error && messages.length === 0 && uploads.length === 0 && (
							<div className='flex justify-center'>
								<p className='rounded-lg bg-white px-4 py-2 text-sm text-gray-500 shadow-sm'>No messages yet. Say hello 👋</p>
							</div>
						)}
						{messages.map((msg, msgIndex, list) => {
							if (msg.type === 'system') {
								return <div id={`message-${msg._id}`} key={msg._id} className='flex justify-center'><p className='max-w-[85%] rounded-full bg-purple-100 px-3 py-1.5 text-center text-xs text-purple-800'>{systemMessageText(msg, participantName)}</p></div>;
							}
							const isUserMessage = msg.sender === user?._id;
							const prevMsg = msgIndex > 0 ? list[msgIndex - 1] : null;
							const continuesGroup = !!prevMsg && !isSystemMessage(prevMsg) && prevMsg.sender === msg.sender;
							const showTail = !continuesGroup;
							const reactionCounts = new Map<string, number>();
							for (const reaction of msg.reactions || []) reactionCounts.set(reaction.emoji, (reactionCounts.get(reaction.emoji) || 0) + 1);
							const myReaction = msg.reactions?.find((reaction) => reaction.user === user?._id)?.emoji;
							const canDelete = msg.status !== 'sending' && msg.status !== 'failed';
							const canDeleteForEveryone =
								isUserMessage && !msg.deleted && canDelete && Date.now() - new Date(msg.createdAt).getTime() <= DELETE_EVERYONE_WINDOW_MS;
							const canEdit =
								isUserMessage && !msg.deleted && canDelete && !!msg.content.trim() && Date.now() - new Date(msg.createdAt).getTime() <= DELETE_EVERYONE_WINDOW_MS;
							return (
								<div id={`message-${msg._id}`} className={`flex scroll-mt-24 ${isUserMessage ? 'justify-end' : 'justify-start'} ${continuesGroup ? '!mt-1' : ''} ${highlightedMessageId === msg._id ? 'rounded-xl ring-2 ring-yellow-400 ring-offset-2' : ''}`} key={msg._id}>
									<div
										className={`relative max-w-[85%] rounded-xl border px-4 py-3 shadow-sm lg:max-w-2xl ${
											isUserMessage ? 'border-[#FFE1FE] bg-[#FFE1FE] text-black' : 'border-gray-200 bg-white text-gray-900'
										} ${showTail ? (isUserMessage ? 'rounded-tr-none' : 'rounded-tl-none') : ''}`}
									>
										{/* Pointed tail at the top corner on the sender's side: 8 px stick out into the list's padding and 2 px lie over the bubble's border */}
										{showTail &&
											(isUserMessage ? (
												<svg aria-hidden width='10' height='12' viewBox='0 0 10 12' className='pointer-events-none absolute' style={{ top: -1, right: -9 }}>
													<path d='M0 0 H10 L2 12 H0 Z' fill='#FFE1FE' />
												</svg>
											) : (
												<svg aria-hidden width='10' height='12' viewBox='0 0 10 12' className='pointer-events-none absolute' style={{ top: -1, left: -9 }}>
													<path d='M10 0 H0 L8 12 H10 Z' fill='#FFFFFF' />
													{/* the bubble's grey border, continued around the tail */}
													<path d='M10 0.5 H0.9 L8.5 12' fill='none' stroke='#E5E7EB' strokeWidth='1' />
												</svg>
											))}
										{isGroup && !isUserMessage && !continuesGroup && <p className='mb-1 text-xs font-semibold text-purple-700'>{participantName(msg.sender)}</p>}
										{!msg.deleted && msg.replyTo && (
											<button
												type='button'
												onClick={() => document.getElementById(`message-${msg.replyTo?._id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
												className='mb-2 block w-full rounded-md border-l-2 border-purple-400 bg-black/5 px-2 py-1 text-left'
											>
												<span className='block truncate text-xs font-semibold text-purple-800'>
													{participantName(msg.replyTo.sender)}
												</span>
												<span className='block truncate text-xs text-gray-600'>{replyPreviewText(msg.replyTo)}</span>
											</button>
										)}
										{!msg.deleted && msg.forwarded && (
											<p className='mb-2 flex items-center gap-1 text-[11px] italic text-gray-500'>
												<Forward className='h-3 w-3' />
												Forwarded
											</p>
										)}
										{!msg.deleted && msg.attachments?.map((attachment, index) => (
											<div className='mb-2 max-w-[100%]' key={index}>
												<RenderAttachment file={fileFormat(attachment.url, attachment.kind)} url={fileUrl(attachment.url)} name={attachment.name} />
											</div>
										))}
										{/* A very long word (or link) breaks inside the bubble instead of running out of it */}
										{msg.deleted ? (
											<p className='text-sm italic text-gray-500'>This message was deleted</p>
										) : editingMessageId === msg._id ? (
											<div className='space-y-2'>
												<textarea
													autoFocus
													aria-label='Edit message'
													maxLength={4000}
													rows={3}
													value={editedContent}
													onChange={(event) => setEditedContent(event.target.value)}
													className='w-full resize-y rounded-md border border-purple-300 bg-white px-2 py-1 text-sm leading-relaxed text-gray-900 outline-none focus:ring-2 focus:ring-purple-400'
												/>
												<div className='flex justify-end gap-2'>
													<button type='button' onClick={cancelEdit} className='rounded-md px-2 py-1 text-xs text-gray-600 hover:bg-gray-100'>
														Cancel
													</button>
													<button
														type='button'
														disabled={!editedContent.trim()}
														onClick={() => void saveEdit(msg._id)}
														className='rounded-md bg-[#641368] px-3 py-1 text-xs font-medium text-white hover:bg-[#7a1a7e] disabled:cursor-not-allowed disabled:opacity-50'
													>
														Save
													</button>
												</div>
											</div>
										) : msg.decryptionError ? (
											<p className='text-sm italic text-amber-800'>{msg.decryptionError}</p>
										) : (
											msg.content && <LinkifiedText className='whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere] sm:text-base' text={msg.content.trim()} />
										)}
										<p className={`mt-1 flex items-center justify-end gap-1 text-right text-[10px] ${isUserMessage ? 'text-black/60' : 'text-gray-400'}`}>
											{!msg.deleted && editingMessageId !== msg._id && (
												<>
													<button type='button' aria-label='Reply to message' title='Reply' onClick={() => startReply(msg)} className='mr-auto flex h-6 items-center gap-1 rounded px-1 text-gray-500 hover:bg-purple-50 hover:text-purple-700'>
														<Reply className='h-3.5 w-3.5' />
														<span>Reply</span>
													</button>
													<button
														type='button'
														aria-label='Add reaction'
														title='Add reaction'
														aria-expanded={reactionPickerMessageId === msg._id}
														onClick={() => setReactionPickerMessageId((active) => (active === msg._id ? null : msg._id))}
														className='flex h-6 items-center rounded px-1 text-gray-500 hover:bg-purple-50 hover:text-purple-700'
													>
														<Smile className='h-3.5 w-3.5' />
													</button>
												</>
											)}
											{canDelete && (
												<DropdownMenu>
													<DropdownMenuTrigger asChild>
														<button type='button' aria-label='Message options' title='Message options' className='flex h-6 items-center rounded px-1 text-gray-500 hover:bg-purple-50 hover:text-purple-700'>
															<MoreHorizontal className='h-4 w-4' />
														</button>
													</DropdownMenuTrigger>
													<DropdownMenuContent side='top' align={isUserMessage ? 'end' : 'start'} className='w-48 rounded-xl border-gray-200 p-1.5 shadow-lg'>
														{!msg.deleted && (
															<>
																<DropdownMenuItem onSelect={() => void setStarred(msg._id, !msg.starred)} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 focus:bg-purple-50 focus:text-purple-800'>
																	{msg.starred ? <StarOff className='h-4 w-4' /> : <Star className='h-4 w-4' />}
																	{msg.starred ? 'Remove star' : 'Star message'}
																</DropdownMenuItem>
																<DropdownMenuItem onSelect={() => setForwardingMessage(msg)} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 focus:bg-purple-50 focus:text-purple-800'>
																	<Forward className='h-4 w-4' />
																	Forward message
																</DropdownMenuItem>
															</>
														)}
														{canEdit && (
															<DropdownMenuItem onSelect={() => startEdit(msg)} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 focus:bg-purple-50 focus:text-purple-800'>
																<Pencil className='h-4 w-4' />
																Edit message
															</DropdownMenuItem>
														)}
														<DropdownMenuItem onSelect={() => void deleteMessage(msg._id, 'me')} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 focus:bg-purple-50 focus:text-purple-800'>
															<Trash2 className='h-4 w-4' />
															Delete for me
														</DropdownMenuItem>
														{canDeleteForEveryone && (
															<DropdownMenuItem onSelect={() => void deleteMessage(msg._id, 'everyone')} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-red-600 focus:bg-red-50 focus:text-red-700'>
																<Trash2 className='h-4 w-4' />
																Delete for everyone
															</DropdownMenuItem>
														)}
													</DropdownMenuContent>
												</DropdownMenu>
											)}
											<span>{formatClock(msg.createdAt)}</span>
											{msg.starred && <Star className='h-3 w-3 fill-amber-400 text-amber-500' aria-label='Starred' />}
											{msg.edited && <span className='italic'>edited</span>}
											{isUserMessage && (
												<span>
													{msg.status === 'sending' && <Clock className='inline h-3 w-3 text-gray-500' />}
													{msg.status === 'failed' && (
														<button type='button' onClick={() => retry(msg._id)} className='font-medium text-red-600 underline'>
															Not sent, tap to retry
														</button>
													)}
													{(!msg.status || msg.status === 'sent') && <Check className='inline h-3 w-3 text-gray-500' />}
													{msg.status === 'delivered' && <CheckCheck className='inline h-3.5 w-3.5 text-gray-500' />}
													{msg.status === 'read' && <CheckCheck className='inline h-3.5 w-3.5 text-sky-500' />}
												</span>
											)}
										</p>
										{!msg.deleted && reactionPickerMessageId === msg._id && (
											<div role='group' aria-label='Choose a reaction' className='absolute bottom-full right-0 z-30 mb-1 flex gap-1 rounded-full border border-gray-200 bg-white p-1.5 shadow-lg'>
												{reactionOptions.map(({ emoji, label }) => (
													<button
														key={emoji}
														type='button'
														aria-label={`React with ${label}`}
														aria-pressed={myReaction === emoji}
														onClick={() => {
															void setReaction(msg._id, myReaction === emoji ? null : emoji);
															setReactionPickerMessageId(null);
														}}
														className={`flex h-9 w-9 items-center justify-center rounded-full text-xl hover:bg-purple-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 ${myReaction === emoji ? 'bg-purple-100' : ''}`}
													>
														{emoji}
													</button>
												))}
											</div>
										)}
										{!msg.deleted && reactionCounts.size > 0 && (
											<div role='group' aria-label='Message reactions' className='mt-2 flex flex-wrap gap-1 border-t border-black/10 pt-2'>
												{[...reactionCounts].map(([emoji, count]) => (
													<button
														key={emoji}
														type='button'
														aria-label={`${myReaction === emoji ? 'Remove your' : 'React with'} ${emoji} reaction, ${count} total`}
														aria-pressed={myReaction === emoji}
														onClick={() => void setReaction(msg._id, myReaction === emoji ? null : emoji)}
														className={`rounded-full border px-2 py-0.5 text-xs ${myReaction === emoji ? 'border-purple-300 bg-purple-100' : 'border-gray-200 bg-white hover:bg-purple-50'}`}
													>
														{emoji} {count}
													</button>
												))}
											</div>
										)}
									</div>
								</div>
							);
						})}
						{uploads.map((u) => (
							<div className='flex justify-end' key={u.id}>
								<div className='flex items-center gap-2 rounded-xl border border-[#FFE1FE] bg-[#FFE1FE]/70 px-4 py-3 text-sm text-gray-700 shadow-sm'>
									<LoaderCircle className='h-4 w-4 animate-spin text-[#641368]' />
									<span>Sending {u.label}…</span>
								</div>
							</div>
						))}
					</>
				) : (
					<div className='flex flex-col items-center space-y-4'>
						{Array.from({ length: 4 }).map((_, index) => (
							<div key={index} className={`flex w-full ${index % 2 === 0 ? 'justify-end' : 'justify-start'}`}>
								<Skeleton className={`h-16 w-[70%] rounded-xl ${index % 2 === 0 ? 'bg-orange-100' : 'bg-gray-100'}`} />
							</div>
						))}
					</div>
				)}
			</div>
			{newMessagesCount > 0 && (
				<button
					type='button'
					aria-label={`Scroll to bottom, ${newMessagesCount} new message${newMessagesCount === 1 ? '' : 's'}`}
					onClick={() => {
						stickToBottom.current = true;
						clearNewMessages();
						bottomRef.current?.scrollTo({ top: bottomRef.current.scrollHeight, behavior: 'smooth' });
					}}
					className='absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full bg-purple-700 px-4 py-2 text-sm font-medium text-white shadow-lg transition-colors hover:bg-purple-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:ring-offset-2'
				>
					<ArrowDown className='h-4 w-4' aria-hidden='true' />
					{newMessagesCount} new message{newMessagesCount === 1 ? '' : 's'}
				</button>
			)}
			</div>

			{/* Typing indicator bar, just above the input */}
			{partnerTyping && (
				<div className='bg-transparent px-3 py-1.5 sm:px-4'>
					<div className='flex w-full items-center justify-start'>
						<div className='flex items-center gap-2 rounded-full border border-purple-200 bg-white/90 px-3.5 py-1.5 shadow-sm backdrop-blur-sm'>
							<span className='text-xs font-medium text-purple-700'>{isGroup ? 'A member is typing' : `${partner?.name || 'User'} is typing`}</span>
							<div className='flex items-center gap-1'>
								<span className='h-1.5 w-1.5 animate-bounce rounded-full bg-purple-600' style={{ animationDelay: '0ms' }} />
								<span className='h-1.5 w-1.5 animate-bounce rounded-full bg-purple-600' style={{ animationDelay: '150ms' }} />
								<span className='h-1.5 w-1.5 animate-bounce rounded-full bg-purple-600' style={{ animationDelay: '300ms' }} />
							</div>
						</div>
					</div>
				</div>
			)}

			{/* Message Input */}
			<div className='sticky bottom-0 z-10 border-t border-purple-100/80 bg-white/95 px-2 pt-2 backdrop-blur sm:px-4' style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
				<input type='file' multiple accept='image/png, image/jpeg, image/jpg, image/gif' style={{ display: 'none' }} onChange={(e) => fileChangeHandler(e, 'Images')} ref={imageRef} />
				<input type='file' multiple accept='.pdf,.doc,.docx' style={{ display: 'none' }} onChange={(e) => fileChangeHandler(e, 'Files')} ref={fileRef} />
				<input type='file' multiple accept='video/*' style={{ display: 'none' }} onChange={(e) => fileChangeHandler(e, 'Videos')} ref={videoRef} />
				{stagedFiles.length > 0 && (
					<div className='mb-2 flex gap-2 overflow-x-auto px-1 pb-1'>
						{stagedFiles.map(({ id, file, preview }) => (
							<div key={id} className='relative flex h-20 w-20 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border border-purple-100 bg-purple-50'>
								{preview ? (
									<img src={preview} alt={file.name || 'Pasted image'} className='h-full w-full object-cover' />
								) : (
									<span className='line-clamp-3 break-all px-1.5 text-center text-[10px] text-gray-700'>{file.name || 'File'}</span>
								)}
								<button type='button' aria-label='Remove' onClick={() => removeStagedFile(id)} className='absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-xs text-white hover:bg-black/80'>
									×
								</button>
							</div>
						))}
					</div>
				)}
				{replyTo && (
					<div className='mb-2 flex items-center gap-3 rounded-lg border-l-2 border-purple-500 bg-purple-50 px-3 py-2' role='status'>
						<div className='min-w-0 flex-1'>
							<p className='truncate text-xs font-semibold text-purple-800'>
								Replying to {replyTo.sender === user?._id ? 'yourself' : participantName(replyTo.sender)}
							</p>
							<p className='truncate text-xs text-gray-600'>{replyPreviewText(replyTo)}</p>
						</div>
						<button type='button' aria-label='Cancel reply' onClick={clearReply} className='rounded p-1 text-gray-500 hover:bg-purple-100 hover:text-purple-800'>
							×
						</button>
					</div>
				)}
				<ChatComposer
					textareaRef={messageInputRef}
					placeholder='Type a message'
					disabled={!partner && !isGroup}
					value={newMessage}
					onChange={(e) => {
						setNewMessage(e.target.value);
						if (e.target.value.trim()) notifyTyping();
					}}
					onSend={handleEnterSend}
					onPaste={handlePaste}
					leading={
						<>
							<EmojiPicker disabled={!partner} onSelect={insertEmoji} />
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button variant='ghost' size='icon' type='button' aria-label='Attach a file' title='Attach a file' className={composerIconClass}>
										<MdAttachFile />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent side='top' align='start' className='w-44 rounded-xl border-gray-200 p-1.5 shadow-lg'>
									<DropdownMenuItem onSelect={() => imageRef.current?.click()} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 focus:bg-purple-50 focus:text-purple-800'>
										<MdImage size={18} className='text-purple-600' />
										Photo
									</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => videoRef.current?.click()} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 focus:bg-purple-50 focus:text-purple-800'>
										<MdVideocam size={18} className='text-purple-600' />
										Video
									</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => fileRef.current?.click()} className='cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 focus:bg-purple-50 focus:text-purple-800'>
										<MdFileCopy size={18} className='text-purple-600' />
										Document
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
							{recording && (
								<>
									<Button variant='ghost' size='icon' type='button' aria-label='Discard recording' title='Discard recording' onClick={cancelRecording} className={`${composerIconClass} text-red-500 hover:text-red-600`}>
										<MdDelete />
									</Button>
									<span className='ml-1 flex shrink-0 items-center gap-1.5 rounded-full bg-red-50 px-2.5 py-1 text-xs font-semibold tabular-nums text-red-600'>
										<span className={`h-1.5 w-1.5 rounded-full bg-red-500 ${recordingPaused ? '' : 'animate-pulse'}`} />
										{Math.floor(recordingSeconds / 60)}:{String(recordingSeconds % 60).padStart(2, '0')}
									</span>
									<Button variant='ghost' size='icon' type='button' aria-label={recordingPaused ? 'Resume recording' : 'Pause recording'} title={recordingPaused ? 'Resume recording' : 'Pause recording'} onClick={togglePauseRecording} className={`${composerIconClass} text-red-500 hover:text-red-600`}>
										{recordingPaused ? <MdMic /> : <MdPause />}
									</Button>
								</>
							)}
							{recording && holdPressRef.current && (
								<span role='status' className='ml-1 shrink-0 text-[11px] font-medium text-red-600'>
									{holdCancelled ? 'Release to cancel' : 'Slide left to cancel'}
								</span>
							)}
						</>
					}
					action={
						recording ? (
							<Button
								type='button'
								aria-label='Send voice message'
								title='Send voice message'
								onClick={() => {
									if (suppressNextMicClickRef.current) {
										suppressNextMicClickRef.current = false;
										return;
									}
									stopRecording(true);
								}}
								onPointerMove={handleHoldPointerMove}
								onPointerUp={handleHoldPointerEnd}
								onPointerCancel={(event) => handleHoldPointerEnd(event, true)}
								className={`${composerActionClass} touch-none`}
							>
								<MdSend className='ml-0.5' />
							</Button>
						) : newMessage.trim() || stagedFiles.length > 0 ? (
							<Button type='button' aria-label='Send message' title='Send message' onClick={handleEnterSend} className={composerActionClass}>
								<MdSend className='ml-0.5' />
							</Button>
						) : (
							<Button
								type='button'
								aria-label='Record voice message'
								title='Click to record, or hold and slide left to cancel'
								onClick={handleMicClick}
								onPointerDown={handleHoldPointerDown}
								onPointerMove={handleHoldPointerMove}
								onPointerUp={handleHoldPointerEnd}
								onPointerCancel={(event) => handleHoldPointerEnd(event, true)}
								className={`${composerActionClass} touch-none sm:bg-transparent sm:text-gray-500 sm:shadow-none sm:hover:bg-gray-100 sm:hover:text-purple-700 sm:[&_svg]:size-[22px]`}
							>
								<MdMic />
							</Button>
						)
					}
				/>
			</div>

			{/* Voice Message Preview Modal */}
			<ImagePreviewDialog
				open={imagePreviewOpen}
				initialFiles={imagePreviewFiles}
				onOpenChange={(open) => {
					setImagePreviewOpen(open);
					if (!open) setImagePreviewFiles([]);
				}}
				onSend={sendImagePreview}
			/>
			<ForwardMessageDialog message={forwardingMessage} chats={chats} onClose={() => setForwardingMessage(null)} />
			{groupDetailsOpen && <GroupChatDialog chat={chat} onClose={() => setGroupDetailsOpen(false)} />}

			<Dialog open={isOpen}>
				<DialogContent>
					<DialogTitle>Preview Voice Message</DialogTitle>
					<DialogClose />
					{audioUrl && <RenderAttachment file='audio' url={audioUrl} />}
					<div className='mt-4 flex justify-end'>
						<Button className='mr-3' onClick={cancelRecording}>
							Cancel
						</Button>
						<Button onClick={sendAudioMessage}>Send Voice Message</Button>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
};
