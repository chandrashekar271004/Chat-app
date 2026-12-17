const mongoose = require('mongoose');
const Chat = require('../models/chat.model');
const Message = require('../models/message.model');
const User = require('../models/user.model');
const { toMessageDto } = require('../utils/messageDto');
const { emitToUser, isOnline } = require('../socket/realtime');
const { otherParticipants } = require('../utils/chatAccess');
const HttpError = require('../utils/httpError');
const { validateEncryptedPayload } = require('../utils/encryptedPayload');
const env = require('../config/env');

const STATUS_RANK = { sent: 0, delivered: 1, read: 2 };

/**
 * Saves a message and delivers it live.
 *  - `id`: the id the sender's app made up, so the sender, the database and the receiver all use the same one (and a retry
 *    of the same message can't be saved twice)
 *  - the sender's other open apps get `messageSent` (the sending app uses it to show the first tick),
 *    the receiver's apps get `newMessageReceived`
 */
const createMessage = async ({ chat, senderId, id, content = '', encryptedPayload, attachments = [], replyTo }) => {
	if (env.requireE2EE && content && !encryptedPayload) throw new HttpError(400, 'Message text must be encrypted in the browser');
	if (encryptedPayload) {
		if (content) throw new HttpError(400, 'Encrypted messages cannot include plaintext');
		const sender = await User.findById(senderId).select('+encryption').lean();
		encryptedPayload = validateEncryptedPayload(encryptedPayload, chat, senderId, sender?.encryption?.publicKey);
	}
	let replyToId = null;
	if (replyTo !== undefined && replyTo !== null && replyTo !== '') {
		if (typeof replyTo !== 'string' || !mongoose.isValidObjectId(replyTo)) throw new HttpError(400, 'A valid reply target is required');
		const original = await Message.findOne({ _id: replyTo, chat: chat._id }, { _id: 1 }).lean();
		if (!original) throw new HttpError(400, 'Reply target must belong to this chat');
		replyToId = original._id;
	}

	const _id = id && mongoose.isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : new mongoose.Types.ObjectId();

	let message = await Message.findById(_id);
	let created = false;
	const matchesRetry = (existing) =>
		String(existing.sender) === String(senderId) &&
		String(existing.chat) === String(chat._id) &&
		existing.content === content &&
		JSON.stringify(existing.encryptedPayload || null) === JSON.stringify(encryptedPayload || null) &&
		String(existing.replyTo || '') === String(replyToId || '');
	if (!message) {
		try {
			message = await Message.create({ _id, chat: chat._id, sender: senderId, content, encryptedPayload, attachments, replyTo: replyToId });
			created = true;
		} catch (error) {
			if (error.code !== 11000) throw error;
			message = await Message.findById(_id);
		}
	}

	if (!message || !matchesRetry(message)) {
		throw new Error('Message id already used');
	}
	if (created) await Chat.updateOne({ _id: chat._id }, { $set: { lastActivityAt: message.createdAt } });

	if (message.replyTo) await message.populate('replyTo', 'sender content attachments deletedAt deleted deletedForEveryone');
	const dto = toMessageDto(message, senderId);
	emitToUser(senderId, 'messageSent', dto);
	if (created) otherParticipants(chat, senderId).forEach((receiverId) => emitToUser(receiverId, 'newMessageReceived', dto));
	return { message, dto };
};

const createSystemMessage = async ({ chat, actorId, systemEvent, notifyActor = true }) => {
	const message = await Message.create({ chat: chat._id, sender: actorId, content: '', systemEvent, type: 'system' });
	await Chat.updateOne({ _id: chat._id }, { $set: { lastActivityAt: message.createdAt } });
	const dto = toMessageDto(message, actorId);
	if (notifyActor) emitToUser(actorId, 'messageSent', dto);
	otherParticipants(chat, actorId).forEach((receiverId) => emitToUser(receiverId, 'newMessageReceived', dto));
	if (!notifyActor && chat.participants.some((participant) => String(participant) === String(actorId))) emitToUser(actorId, 'newMessageReceived', dto);
	return { message, dto };
};

/** Moves messages forward to `status` (never backwards) and tells their senders. Returns the ids that changed. */
const advanceStatus = async ({ chatId, receiverId, messageIds, status }) => {
	const chat = await Chat.findById(chatId, { participants: 1 }).lean();
	if (!chat || !chat.participants.some((participant) => String(participant) === String(receiverId))) return [];
	const filter = { chat: chatId, sender: { $ne: receiverId } };
	if (messageIds) filter._id = { $in: messageIds.filter((id) => mongoose.isValidObjectId(id)) };

	const rows = await Message.find(filter, { _id: 1, sender: 1, status: 1, deliveredTo: 1, readBy: 1 }).lean();
	if (!rows.length) return [];
	const bySender = new Map();
	const updatedIds = [];
	for (const row of rows) {
		const senderId = String(row.sender);
		const recipients = chat.participants.map(String).filter((id) => id !== senderId);
		if (!recipients.includes(String(receiverId))) continue;
		const deliveredTo = new Set((row.deliveredTo || []).map(String));
		const readBy = new Set((row.readBy || []).map(String));
		if (status === 'delivered' || status === 'read') deliveredTo.add(String(receiverId));
		if (status === 'read') readBy.add(String(receiverId));
		const nextStatus = recipients.every((id) => readBy.has(id)) ? 'read' : deliveredTo.size ? 'delivered' : 'sent';
		const alreadyUpdated = deliveredTo.size === (row.deliveredTo || []).length && readBy.size === (row.readBy || []).length && nextStatus === row.status;
		if (alreadyUpdated) continue;
		await Message.updateOne(
			{ _id: row._id },
			{
				$set: {
					deliveredTo: [...deliveredTo],
					readBy: [...readBy],
					status: STATUS_RANK[nextStatus] > STATUS_RANK[row.status] ? nextStatus : row.status,
				},
			}
		);
		updatedIds.push(String(row._id));
		const emittedStatus = STATUS_RANK[nextStatus] > STATUS_RANK[row.status] ? nextStatus : null;
		if (emittedStatus) {
			const key = `${senderId}:${emittedStatus}`;
			bySender.set(key, { senderId, status: emittedStatus, ids: [...(bySender.get(key)?.ids || []), String(row._id)] });
		}
	}
	for (const { senderId, status: updatedStatus, ids } of bySender.values()) {
		emitToUser(senderId, 'messages_status', { chatId: String(chatId), messageIds: ids, status: updatedStatus });
	}
	return updatedIds;
};

module.exports = { createMessage, createSystemMessage, advanceStatus, isOnline };
