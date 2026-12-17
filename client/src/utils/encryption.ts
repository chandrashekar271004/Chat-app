import type { EncryptedPayload, Message } from '~/types';

const VERSION = 1;
const PBKDF2_ITERATIONS = 310000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const privateKeyAad = encoder.encode('vedaz-account-private-key-v1');

export interface StoredEncryptionBundle {
	version: number;
	publicKey: string;
	encryptedPrivateKey: string;
	salt: string;
	iv: string;
	iterations: number;
}

const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
	const buffer = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(buffer).set(bytes);
	return buffer;
};

const encode = (bytes: Uint8Array) => {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const decode = (value: string) => {
	const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
	const binary = atob(base64);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const deriveWrappingKey = async (passphrase: string, salt: Uint8Array, iterations: number) => {
	const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
	return crypto.subtle.deriveKey(
		{ name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
		material,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
};

export const createEncryptionBundle = async (passphrase: string): Promise<{ bundle: StoredEncryptionBundle; privateKey: CryptoKey }> => {
	const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
	const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
	const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const wrappingKey = await deriveWrappingKey(passphrase, salt, PBKDF2_ITERATIONS);
	const encryptedPrivateKey = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: privateKeyAad },
		wrappingKey,
		encoder.encode(JSON.stringify(privateJwk))
	);
	const privateKey = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
	return {
		bundle: {
			version: VERSION,
			publicKey: encode(encoder.encode(JSON.stringify(publicJwk))),
			encryptedPrivateKey: encode(new Uint8Array(encryptedPrivateKey)),
			salt: encode(salt),
			iv: encode(iv),
			iterations: PBKDF2_ITERATIONS,
		},
		privateKey,
	};
};

export const unlockEncryptionBundle = async (bundle: StoredEncryptionBundle, passphrase: string) => {
	if (bundle.version !== VERSION || bundle.iterations !== PBKDF2_ITERATIONS) throw new Error('Unsupported encryption key format.');
	const wrappingKey = await deriveWrappingKey(passphrase, decode(bundle.salt), bundle.iterations);
	const plaintext = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: decode(bundle.iv), additionalData: privateKeyAad },
		wrappingKey,
		decode(bundle.encryptedPrivateKey)
	);
	const privateJwk = JSON.parse(decoder.decode(plaintext)) as JsonWebKey;
	return crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
};

const importPublicKey = async (encoded: string) => {
	const jwk = JSON.parse(decoder.decode(decode(encoded))) as JsonWebKey;
	return crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
};

const deriveMessageWrappingKey = async (privateKey: CryptoKey, publicKey: CryptoKey, chatId: string, messageId: string) => {
	const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
	const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
	return crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: encoder.encode(`${chatId}:${messageId}`),
			info: encoder.encode('vedaz-message-key-v1'),
		},
		material,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
};

const envelopeAad = (chatId: string, messageId: string, recipientId: string) =>
	encoder.encode(`${chatId}:${messageId}:${recipientId}`);

export const encryptMessage = async (
	privateKey: CryptoKey,
	senderPublicKey: string,
	chatId: string,
	messageId: string,
	text: string,
	recipients: Array<{ userId: string; publicKey: string }>
): Promise<EncryptedPayload> => {
	const contentKeyBytes = randomBytes(32);
	const contentKey = await crypto.subtle.importKey('raw', contentKeyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
	const iv = randomBytes(12);
	const ciphertext = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: encoder.encode(`${chatId}:${messageId}`) },
		contentKey,
		encoder.encode(text)
	);
	const envelopes = await Promise.all(
		recipients.map(async ({ userId, publicKey }) => {
			const wrappingKey = await deriveMessageWrappingKey(privateKey, await importPublicKey(publicKey), chatId, messageId);
			const envelopeIv = randomBytes(12);
			const wrappedKey = await crypto.subtle.encrypt(
				{ name: 'AES-GCM', iv: envelopeIv, additionalData: envelopeAad(chatId, messageId, userId) },
				wrappingKey,
				contentKeyBytes
			);
			return { recipientId: userId, iv: encode(envelopeIv), wrappedKey: encode(new Uint8Array(wrappedKey)) };
		})
	);
	return {
		version: VERSION,
		senderPublicKey,
		iv: encode(iv),
		ciphertext: encode(new Uint8Array(ciphertext)),
		envelopes,
	};
};

const decryptContent = async (privateKey: CryptoKey, userId: string, chatId: string, messageId: string, payload: EncryptedPayload) => {
	const envelope = payload.envelopes.find((item) => item.recipientId === userId);
	if (!envelope) throw new Error('No key envelope for this account');
	const wrappingKey = await deriveMessageWrappingKey(
		privateKey,
		await importPublicKey(payload.senderPublicKey),
		chatId,
		messageId
	);
	const rawContentKey = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: decode(envelope.iv), additionalData: envelopeAad(chatId, messageId, userId) },
		wrappingKey,
		decode(envelope.wrappedKey)
	);
	const contentKey = await crypto.subtle.importKey('raw', rawContentKey, { name: 'AES-GCM' }, false, ['decrypt']);
	const plaintext = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: decode(payload.iv), additionalData: encoder.encode(`${chatId}:${messageId}`) },
		contentKey,
		decode(payload.ciphertext)
	);
	return decoder.decode(plaintext);
};

export const decryptMessage = async (privateKey: CryptoKey, userId: string, message: Message): Promise<Message> => {
	if (!message.encryptedPayload) return message;
	if (!message.encryptedPayload.envelopes.some((item) => item.recipientId === userId)) {
		return { ...message, content: '', decryptionError: 'This message was not encrypted for this account.' };
	}
	try {
		const content = await decryptContent(privateKey, userId, message.chat, message._id, message.encryptedPayload);
		let replyTo = message.replyTo;
		if (replyTo?.encryptedPayload) {
			try {
				replyTo = { ...replyTo, content: await decryptContent(privateKey, userId, message.chat, replyTo._id, replyTo.encryptedPayload) };
			} catch {
				replyTo = { ...replyTo, content: 'Encrypted message' };
			}
		}
		return { ...message, content, replyTo };
	} catch {
		return { ...message, content: '', decryptionError: 'This message cannot be decrypted with the available key.' };
	}
};
