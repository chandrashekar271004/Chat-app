import type { EncryptedPayload, MessageReply } from '~/types';

export interface OutboxMessage {
	id: string;
	chatId: string;
	encryptedPayload?: EncryptedPayload;
	text?: string;
	replyTo?: MessageReply | null;
	replyToId?: string | null;
	createdAt: string;
	state: 'queued' | 'blocked';
}

export const isEncryptedOutboxMessage = (message: OutboxMessage): message is OutboxMessage & { encryptedPayload: EncryptedPayload } =>
	!!message.encryptedPayload;

export interface OutboxDeliveryStatus {
	id: string;
	chatId: string;
	status: 'sent' | 'failed';
}

export const OUTBOX_REQUEST_EVENT = 'vedaz:outbox-request';
export const OUTBOX_STATUS_EVENT = 'vedaz:outbox-status';

export const requestOutboxFlush = () => window.dispatchEvent(new Event(OUTBOX_REQUEST_EVENT));

export const publishOutboxStatus = (detail: OutboxDeliveryStatus) =>
	window.dispatchEvent(new CustomEvent<OutboxDeliveryStatus>(OUTBOX_STATUS_EVENT, { detail }));

const storageKey = (userId: string) => `vedaz:outbox:${userId}`;

const isOutboxMessage = (value: unknown): value is OutboxMessage => {
	if (!value || typeof value !== 'object') return false;
	const message = value as Partial<OutboxMessage>;
	const encrypted = !!message.encryptedPayload &&
		typeof message.encryptedPayload === 'object' &&
		message.encryptedPayload.version === 1 &&
		typeof message.encryptedPayload.ciphertext === 'string' &&
		Array.isArray(message.encryptedPayload.envelopes);
	const legacyPlaintext = typeof message.text === 'string' &&
		message.text.length > 0 &&
		message.text.length <= 4000 &&
		(message.replyTo === undefined || message.replyTo === null ||
			(typeof message.replyTo === 'object' &&
				typeof message.replyTo._id === 'string' &&
				typeof message.replyTo.sender === 'string' &&
				typeof message.replyTo.content === 'string'));
	return (
		typeof message.id === 'string' &&
		/^[a-f\d]{24}$/i.test(message.id) &&
		typeof message.chatId === 'string' &&
		/^[a-f\d]{24}$/i.test(message.chatId) &&
		(encrypted || legacyPlaintext) &&
		(message.replyToId === undefined || message.replyToId === null || (typeof message.replyToId === 'string' && /^[a-f\d]{24}$/i.test(message.replyToId))) &&
		typeof message.createdAt === 'string' &&
		Number.isFinite(Date.parse(message.createdAt)) &&
		(message.state === 'queued' || message.state === 'blocked')
	);
};

export const readOutbox = (userId: string): OutboxMessage[] => {
	const stored = window.localStorage.getItem(storageKey(userId));
	if (stored === null) return [];
	const parsed: unknown = JSON.parse(stored);
	if (!Array.isArray(parsed) || !parsed.every(isOutboxMessage)) {
		throw new Error('The saved offline message queue has an invalid format.');
	}
	return parsed;
};

export const writeOutbox = (userId: string, messages: OutboxMessage[]) => {
	const key = storageKey(userId);
	if (messages.length === 0) window.localStorage.removeItem(key);
	else window.localStorage.setItem(key, JSON.stringify(messages));
};

export const enqueueOutboxMessage = (userId: string, message: OutboxMessage) => {
	const messages = readOutbox(userId);
	const existing = messages.findIndex((item) => item.id === message.id);
	if (existing >= 0) {
		if (
			messages[existing].chatId !== message.chatId ||
			JSON.stringify(messages[existing].encryptedPayload) !== JSON.stringify(message.encryptedPayload) ||
			messages[existing].text !== message.text ||
			messages[existing].replyToId !== message.replyToId
		) {
			throw new Error('An offline message id was reused with different content.');
		}
		return;
	}
	writeOutbox(userId, [...messages, message]);
};

export const replaceOutboxMessage = (userId: string, id: string, replacement: OutboxMessage) => {
	const messages = readOutbox(userId);
	const index = messages.findIndex((message) => message.id === id);
	if (index < 0) throw new Error('The saved offline message no longer exists.');
	if (replacement.id !== id || replacement.chatId !== messages[index].chatId) {
		throw new Error('The replacement offline message does not match the saved message.');
	}
	messages[index] = replacement;
	writeOutbox(userId, messages);
};

export const updateOutboxMessage = (userId: string, id: string, state: OutboxMessage['state']) => {
	const messages = readOutbox(userId);
	writeOutbox(userId, messages.map((message) => (message.id === id ? { ...message, state } : message)));
};

export const removeOutboxMessage = (userId: string, id: string) => {
	const messages = readOutbox(userId);
	writeOutbox(userId, messages.filter((message) => message.id !== id));
};
