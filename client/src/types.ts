export interface User {
	_id: string;
	name: string;
	email?: string;
	avatarUrl?: string;
	about?: string;
	lastSeenAt?: string | null;
}

export interface EncryptedKeyEnvelope {
	recipientId: string;
	iv: string;
	wrappedKey: string;
}

export interface EncryptedPayload {
	version: number;
	senderPublicKey: string;
	iv: string;
	ciphertext: string;
	envelopes: EncryptedKeyEnvelope[];
}

export type MessageStatus = 'sending' | 'failed' | 'sent' | 'delivered' | 'read';

export interface Attachment {
	url: string;
	name?: string;
	kind?: 'image' | 'video' | 'audio' | 'file';
	mimetype?: string;
	size?: number;
}

export interface MessageReply {
	_id: string;
	sender: string;
	content: string;
	encryptedPayload?: EncryptedPayload | null;
	attachments?: Attachment[];
	deleted?: boolean;
	decryptionError?: string;
}

export interface MessageReaction {
	user: string;
	emoji: string;
}

export interface SystemEvent {
	action: 'created' | 'renamed' | 'added' | 'removed' | 'left' | 'promoted' | 'demoted';
	actorId?: string;
	targetId?: string;
}

export interface Message {
	_id: string;
	chat: string;
	/** the sender's user id */
	sender: string;
	content: string;
	encryptedPayload?: EncryptedPayload | null;
	attachments?: Attachment[];
	replyTo?: MessageReply | null;
	decryptionError?: string;
	reactions?: MessageReaction[];
	deleted?: boolean;
	deletedAt?: string;
	edited?: boolean;
	editedAt?: string | null;
	starred?: boolean;
	forwarded?: boolean;
	type?: 'text' | 'system';
	systemEvent?: SystemEvent | null;
	status: MessageStatus;
	createdAt: string;
}

export interface Partner extends User {
	online?: boolean;
}

export interface LastMessage {
	_id?: string;
	type?: 'text' | 'system';
	content: string;
	encrypted?: boolean;
	systemEvent?: SystemEvent | null;
	hasAttachments: boolean;
	senderId: string;
	status: MessageStatus;
	createdAt: string;
}

export interface ChatSettings {
	pinned: boolean;
	muted: boolean;
	archived: boolean;
}

export type ChatSettingsUpdate = Partial<ChatSettings>;

export interface ChatSummary {
	_id: string;
	type?: 'direct' | 'group';
	name?: string;
	partner: Partner | null;
	participants: Partner[];
	admins: string[];
	lastActivityAt: string;
	pinned?: boolean;
	muted?: boolean;
	archived?: boolean;
	lastMessage?: LastMessage | null;
	unreadCount?: number;
}
