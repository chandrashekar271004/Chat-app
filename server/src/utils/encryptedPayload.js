const mongoose = require('mongoose');
const HttpError = require('./httpError');

const isBase64Url = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);

const validateEncryptedPayload = (payload, chat, senderId, expectedSenderPublicKey) => {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.version !== 1) {
		throw new HttpError(400, 'A supported encrypted message is required');
	}
	if (!isBase64Url(payload.senderPublicKey, 100, 2048) || !isBase64Url(payload.iv, 12, 24) || !isBase64Url(payload.ciphertext, 23, 20000)) {
		throw new HttpError(400, 'The encrypted message payload is invalid');
	}
	if (!expectedSenderPublicKey || payload.senderPublicKey !== expectedSenderPublicKey) {
		throw new HttpError(400, 'The encrypted message key does not match your registered public key');
	}
	if (!Array.isArray(payload.envelopes) || payload.envelopes.length !== chat.participants.length) {
		throw new HttpError(400, 'A decryption key is required for every chat participant');
	}

	const expectedRecipients = new Set(chat.participants.map(String));
	const recipients = new Set();
	const envelopes = payload.envelopes.map((envelope) => {
		if (!envelope || typeof envelope !== 'object' || !mongoose.isValidObjectId(envelope.recipientId)) {
			throw new HttpError(400, 'The encrypted message has an invalid key envelope');
		}
		const recipientId = String(envelope.recipientId);
		if (!expectedRecipients.has(recipientId) || recipients.has(recipientId)) {
			throw new HttpError(400, 'The encrypted message has an invalid recipient');
		}
		if (!isBase64Url(envelope.iv, 12, 24) || !isBase64Url(envelope.wrappedKey, 32, 256)) {
			throw new HttpError(400, 'The encrypted message has an invalid key envelope');
		}
		recipients.add(recipientId);
		return { recipientId, iv: envelope.iv, wrappedKey: envelope.wrappedKey };
	});

	if (!expectedRecipients.has(String(senderId)) || recipients.size !== expectedRecipients.size) {
		throw new HttpError(400, 'The encrypted message is missing a chat participant');
	}
	return { version: 1, senderPublicKey: payload.senderPublicKey, iv: payload.iv, ciphertext: payload.ciphertext, envelopes };
};

module.exports = { validateEncryptedPayload };
