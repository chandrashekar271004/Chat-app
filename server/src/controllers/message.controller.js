const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const Chat = require('../models/chat.model');
const Message = require('../models/message.model');
const User = require('../models/user.model');
const asyncHandler = require('../utils/asyncHandler');
const HttpError = require('../utils/httpError');
const { isId, requireChatFor, otherParticipants } = require('../utils/chatAccess');
const { toMessageDto } = require('../utils/messageDto');
const { kindOfMime, UPLOAD_DIR } = require('../middleware/upload');
const { createMessage, advanceStatus } = require('../services/messageService');
const { emitToUser } = require('../socket/realtime');
const { validateEncryptedPayload } = require('../utils/encryptedPayload');
const env = require('../config/env');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_FORWARD_COPY_BYTES = 250 * 1024 * 1024;
const DELETE_EVERYONE_WINDOW_MS = 15 * 60 * 1000;
const EDIT_WINDOW_MS = 15 * 60 * 1000;
const VALID_REACTIONS = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏']);
const emitToOthers = (chat, userId, event, payload) => otherParticipants(chat, userId).forEach((recipientId) => emitToUser(recipientId, event, payload));

// GET /api/messages/:chatId?limit=50&before=<messageId>
// Returns one page of messages, oldest first. `before` is the id of the oldest message you already have: pass it to get
// the page before that one. `hasMore` says if there are older messages still.
const listMessages = asyncHandler(async (req, res) => {
	const chat = await requireChatFor(req.params.chatId, req.user._id);
	const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);

	const filter = { chat: chat._id, deletedFor: { $ne: req.user._id } };
	if (req.query.before) {
		const cursor = await Message.findOne({ _id: req.query.before, chat: chat._id }, { createdAt: 1 }).lean();
		if (!cursor) throw new HttpError(400, 'Unknown "before" message');
		filter.$or = [{ createdAt: { $lt: cursor.createdAt } }, { createdAt: cursor.createdAt, _id: { $lt: cursor._id } }];
	}
	const page = await Message.find(filter).populate('replyTo', 'sender content encryptedPayload attachments deletedAt deleted deletedForEveryone').sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
	const hasMore = page.length > limit;
	const messages = page.slice(0, limit).reverse().map((message) => toMessageDto(message, req.user._id));
	res.json({ success: true, messages, hasMore });
});

// GET /api/messages/:chatId/search?q=term&limit=20&before=<messageId>
// Searches a member's visible messages and returns the newest matches first.
const searchMessages = asyncHandler(async (req, res) => {
	const chat = await requireChatFor(req.params.chatId, req.user._id);
	const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
	if (!q || q.length > 200) throw new HttpError(400, 'Search query must be between 1 and 200 characters');

	let limit = DEFAULT_SEARCH_LIMIT;
	if (req.query.limit !== undefined) {
		if (typeof req.query.limit !== 'string' || !/^\d+$/.test(req.query.limit)) throw new HttpError(400, 'Limit must be an integer between 1 and 100');
		limit = Number(req.query.limit);
		if (limit < 1 || limit > MAX_LIMIT) throw new HttpError(400, 'Limit must be an integer between 1 and 100');
	}

	const filter = {
		chat: chat._id,
		$text: { $search: q },
		deletedFor: { $ne: req.user._id },
		deletedAt: null,
		deletedForEveryone: { $ne: true },
	};
	if (req.query.before !== undefined) {
		if (typeof req.query.before !== 'string' || !isId(req.query.before)) throw new HttpError(400, 'A valid "before" message id is required');
		const cursor = await Message.findOne({ _id: req.query.before, chat: chat._id }, { createdAt: 1 }).lean();
		if (!cursor) throw new HttpError(400, 'Unknown "before" message');
		filter.$or = [{ createdAt: { $lt: cursor.createdAt } }, { createdAt: cursor.createdAt, _id: { $lt: cursor._id } }];
	}

	const page = await Message.find(filter)
		.populate('replyTo', 'sender content encryptedPayload attachments deletedAt deleted deletedForEveryone')
		.sort({ createdAt: -1, _id: -1 })
		.limit(limit + 1)
		.lean();
	const hasMore = page.length > limit;
	const messages = page.slice(0, limit).map((message) => toMessageDto(message, req.user._id));
	res.json({ messages, hasMore });
});

// PUT /api/messages/read/:chatId: I opened the chat, so everything the other person sent is read
const markChatRead = asyncHandler(async (req, res) => {
	const chat = await requireChatFor(req.params.chatId, req.user._id);
	const updated = await advanceStatus({ chatId: chat._id, receiverId: req.user._id, status: 'read' });
	res.json({ success: true, updated: updated.length });
});

// PATCH /api/messages/:messageId { content }
const editMessage = asyncHandler(async (req, res) => {
	if (!isId(req.params.messageId)) throw new HttpError(400, 'A valid message id is required');
	const body = req.body;
	if (!body || typeof body !== 'object' || Array.isArray(body) || (typeof body.content !== 'string' && !body.encryptedPayload)) throw new HttpError(400, 'Message text is required');
	const content = typeof body.content === 'string' ? body.content.trim() : '';
	if (env.requireE2EE && !body.encryptedPayload) throw new HttpError(400, 'Message text must be encrypted in the browser');
	if (!content && !body.encryptedPayload) throw new HttpError(400, 'Message text cannot be empty');
	if (body.encryptedPayload && content) throw new HttpError(400, 'Encrypted messages cannot include plaintext');
	if (content.length > 4000) throw new HttpError(400, 'Message is too long (max 4000 characters)');

	const message = await Message.findById(req.params.messageId, { chat: 1, sender: 1, createdAt: 1, deletedAt: 1, deletedForEveryone: 1, type: 1 });
	if (!message) throw new HttpError(404, 'Message not found');
	const chat = await requireChatFor(message.chat, req.user._id);
	let encryptedPayload = null;
	if (body.encryptedPayload) {
		const sender = await User.findById(req.user._id).select('+encryption').lean();
		encryptedPayload = validateEncryptedPayload(body.encryptedPayload, chat, req.user._id, sender?.encryption?.publicKey);
	}
	const userId = req.user._id;
	if (message.type === 'system') throw new HttpError(400, 'System messages cannot be edited');
	if (String(message.sender) !== String(userId)) throw new HttpError(403, 'Only the sender can edit a message');
	if (message.deletedAt || message.deletedForEveryone) throw new HttpError(400, 'Deleted messages cannot be edited');
	if (Date.now() - new Date(message.createdAt).getTime() > EDIT_WINDOW_MS) throw new HttpError(403, 'Messages can only be edited within 15 minutes');

	const updated = await Message.findOneAndUpdate(
		{
			_id: message._id,
			sender: userId,
			createdAt: { $gte: new Date(Date.now() - EDIT_WINDOW_MS) },
			deletedAt: null,
			deletedForEveryone: { $ne: true },
		},
		{ $set: { content, encryptedPayload, editedAt: new Date() } },
		{ new: true }
	);
	if (!updated) throw new HttpError(409, 'Message changed and could not be edited');
	const dto = toMessageDto(updated, userId);
	const event = { ...dto, chat: String(chat._id) };
	emitToUser(userId, 'messageEdited', event);
	emitToOthers(chat, userId, 'messageEdited', event);
	res.json({ success: true, message: event });
});

// DELETE /api/messages/:messageId { mode: "me" | "everyone" }
const deleteMessage = asyncHandler(async (req, res) => {
	if (!isId(req.params.messageId)) throw new HttpError(400, 'A valid message id is required');
	const body = req.body;
	if (!body || typeof body !== 'object' || Array.isArray(body) || !['me', 'everyone'].includes(body.mode)) {
		throw new HttpError(400, 'Choose whether to delete the message for you or everyone');
	}

	const message = await Message.findById(req.params.messageId);
	if (!message) throw new HttpError(404, 'Message not found');
	const chat = await requireChatFor(message.chat, req.user._id);
	const userId = req.user._id;
	if (message.type === 'system') throw new HttpError(400, 'System messages cannot be deleted');

	if (body.mode === 'me') {
		await Message.updateOne({ _id: message._id }, { $addToSet: { deletedFor: userId } });
		const event = { chatId: String(chat._id), messageId: String(message._id), mode: 'me', userId: String(userId) };
		emitToUser(userId, 'messageDeleted', event);
		return res.json({ success: true, ...event });
	}

	if (String(message.sender) !== String(userId)) throw new HttpError(403, 'Only the sender can delete a message for everyone');
	if ((!message.deletedAt || !message.deletedForEveryone) && Date.now() - new Date(message.createdAt).getTime() > DELETE_EVERYONE_WINDOW_MS) {
		throw new HttpError(403, 'Messages can only be deleted for everyone within 15 minutes');
	}

	const deletedAt = message.deletedAt || new Date();
	if (!message.deletedAt || !message.deletedForEveryone) {
		await Message.updateOne(
			{ _id: message._id },
			{ $set: { content: '', deletedAt, deletedForEveryone: true, reactions: [] } }
		);
	}
	const current = await Message.findById(message._id, { attachments: 1, deletedAt: 1 }).lean();
	const filePaths = (current?.attachments || []).map((attachment) => {
		const prefix = '/uploads/';
		const filename = typeof attachment.url === 'string' && attachment.url.startsWith(prefix) ? attachment.url.slice(prefix.length) : '';
		if (!filename || path.basename(filename) !== filename) throw new HttpError(500, 'Could not safely remove a message attachment');
		return path.join(UPLOAD_DIR, filename);
	});
	await Promise.all(filePaths.map((filePath) => fs.rm(filePath, { force: true })));
	await Message.updateOne({ _id: message._id }, { $set: { attachments: [] } });

	const event = { chatId: String(chat._id), messageId: String(message._id), mode: 'everyone', deletedAt: (current?.deletedAt || deletedAt).toISOString() };
	emitToUser(userId, 'messageDeleted', event);
	emitToOthers(chat, userId, 'messageDeleted', event);
	res.json({ success: true, ...event });
});

// PUT /api/messages/:messageId/reactions { emoji: string | null }
const setReaction = asyncHandler(async (req, res) => {
	if (!isId(req.params.messageId)) throw new HttpError(400, 'A valid message id is required');
	const body = req.body;
	if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.prototype.hasOwnProperty.call(body, 'emoji')) throw new HttpError(400, 'Choose a reaction or send null to remove it');
	const emoji = body.emoji;
	if (emoji !== null && (typeof emoji !== 'string' || !VALID_REACTIONS.has(emoji))) throw new HttpError(400, 'Unsupported reaction');

	const message = await Message.findById(req.params.messageId, { chat: 1, deletedAt: 1, deletedForEveryone: 1, type: 1 });
	if (!message) throw new HttpError(404, 'Message not found');
	if (message.type === 'system') throw new HttpError(400, 'System messages cannot have reactions');
	if (message.deletedAt || message.deletedForEveryone) throw new HttpError(400, 'Deleted messages cannot have reactions');
	const chat = await requireChatFor(message.chat, req.user._id);
	const userId = req.user._id;
	await Message.updateOne({ _id: message._id }, [
		{
			$set: {
				reactions: {
					$concatArrays: [
						{
							$filter: {
								input: { $ifNull: ['$reactions', []] },
								as: 'reaction',
								cond: { $ne: ['$$reaction.user', userId] },
							},
						},
						emoji === null ? [] : [{ user: userId, emoji }],
					],
				},
			},
		},
	]);
	const updated = await Message.findById(message._id, { reactions: 1 }).lean();
	const reactions = (updated?.reactions || []).map((reaction) => ({ user: String(reaction.user), emoji: reaction.emoji }));
	const event = { chatId: String(chat._id), messageId: String(message._id), reactions };
	emitToUser(userId, 'messageReactionsUpdated', event);
	emitToOthers(chat, userId, 'messageReactionsUpdated', event);
	res.json({ success: true, reactions });
});

// GET /api/messages/starred?limit=50&before=<messageId>
const listStarredMessages = asyncHandler(async (req, res) => {
	const userId = req.user._id;
	const chats = await Chat.find({ participants: userId }, { _id: 1 }).lean();
	const filter = {
		chat: { $in: chats.map((chat) => chat._id) },
		starredBy: userId,
		deletedFor: { $ne: userId },
		deletedAt: null,
		deletedForEveryone: { $ne: true },
	};
	let limit = 50;
	if (req.query.limit !== undefined) {
		if (typeof req.query.limit !== 'string' || !/^\d+$/.test(req.query.limit)) throw new HttpError(400, 'Limit must be an integer between 1 and 100');
		limit = Number(req.query.limit);
		if (limit < 1 || limit > 100) throw new HttpError(400, 'Limit must be an integer between 1 and 100');
	}
	if (req.query.before !== undefined) {
		if (typeof req.query.before !== 'string' || !isId(req.query.before)) throw new HttpError(400, 'A valid "before" message id is required');
		const cursor = await Message.findOne({ ...filter, _id: req.query.before }, { createdAt: 1 }).lean();
		if (!cursor) throw new HttpError(400, 'Unknown "before" message');
		filter.$or = [{ createdAt: { $lt: cursor.createdAt } }, { createdAt: cursor.createdAt, _id: { $lt: cursor._id } }];
	}
	const page = await Message.find(filter).populate('replyTo', 'sender content encryptedPayload attachments deletedAt deleted deletedForEveryone').sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
	res.json({ success: true, messages: page.slice(0, limit).map((message) => toMessageDto(message, userId)), hasMore: page.length > limit });
});

// PUT /api/messages/:messageId/star { starred }
const setStarred = asyncHandler(async (req, res) => {
	if (!isId(req.params.messageId)) throw new HttpError(400, 'A valid message id is required');
	if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || typeof req.body.starred !== 'boolean') {
		throw new HttpError(400, 'Starred must be a boolean');
	}
	const message = await Message.findById(req.params.messageId);
	if (!message || message.deletedAt || message.deletedForEveryone || message.deletedFor.some((id) => String(id) === String(req.user._id))) {
		throw new HttpError(404, 'Message not found');
	}
	const chat = await requireChatFor(message.chat, req.user._id);
	const starred = req.body.starred;
	await Message.updateOne({ _id: message._id }, starred ? { $addToSet: { starredBy: req.user._id } } : { $pull: { starredBy: req.user._id } });
	const event = { chatId: String(chat._id), messageId: String(message._id), starred };
	emitToUser(req.user._id, 'messageStarred', event);
	res.json({ success: true, starred });
});

// POST /api/messages/:messageId/forward { chatIds: string[] }
const forwardMessage = asyncHandler(async (req, res) => {
	if (!isId(req.params.messageId)) throw new HttpError(400, 'A valid message id is required');
	const body = req.body;
	if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.chatIds) || body.chatIds.length < 1 || body.chatIds.length > 10) {
		throw new HttpError(400, 'Choose between 1 and 10 chats to forward to');
	}
	const targetIds = body.chatIds;
	if (targetIds.some((id) => typeof id !== 'string' || !isId(id)) || new Set(targetIds).size !== targetIds.length) {
		throw new HttpError(400, 'Choose valid, unique chat ids');
	}

	const source = await Message.findById(req.params.messageId);
	if (!source || source.type === 'system' || source.deletedAt || source.deletedForEveryone || source.deletedFor.some((id) => String(id) === String(req.user._id))) {
		throw new HttpError(404, 'Message not found');
	}
	await requireChatFor(source.chat, req.user._id);
	if (targetIds.includes(String(source.chat))) throw new HttpError(400, 'Choose a different chat to forward to');
	const targetChats = await Chat.find({ _id: { $in: targetIds }, participants: req.user._id });
	if (targetChats.length !== targetIds.length) throw new HttpError(404, 'One or more target chats were not found');
	const copySize = (source.attachments || []).reduce((total, attachment) => total + (Number(attachment.size) || 0), 0) * targetIds.length;
	if (copySize > MAX_FORWARD_COPY_BYTES) throw new HttpError(413, 'Forwarding these attachments would exceed the 250 MB limit');
	const chatsById = new Map(targetChats.map((chat) => [String(chat._id), chat]));
	const orderedTargets = targetIds.map((id) => chatsById.get(id));
	const encryptedForwards = new Map();
	if (source.encryptedPayload) {
		if (!Array.isArray(body.encryptedPayloads) || body.encryptedPayloads.length !== orderedTargets.length) {
			throw new HttpError(400, 'Encrypted forwards must include a new encrypted message for every target chat');
		}
		for (const item of body.encryptedPayloads) {
			if (!item || typeof item.chatId !== 'string' || typeof item.messageId !== 'string' || !isId(item.messageId)) {
				throw new HttpError(400, 'An encrypted forward has invalid message details');
			}
			const target = chatsById.get(item.chatId);
			if (!target || encryptedForwards.has(item.chatId)) throw new HttpError(400, 'Encrypted forwards must match each target chat');
			const sender = await User.findById(req.user._id).select('+encryption').lean();
			encryptedForwards.set(item.chatId, {
				_id: new mongoose.Types.ObjectId(item.messageId),
				encryptedPayload: validateEncryptedPayload(item.encryptedPayload, target, req.user._id, sender?.encryption?.publicKey),
			});
		}
		if (encryptedForwards.size !== orderedTargets.length) throw new HttpError(400, 'Encrypted forwards must match each target chat');
	} else if (env.requireE2EE && source.content) {
		throw new HttpError(400, 'This older plaintext message cannot be forwarded securely');
	}
	const copiedFiles = [];
	const createdAt = new Date();
	const forwards = [];

	try {
		for (const target of orderedTargets) {
			const attachments = [];
			for (const attachment of source.attachments || []) {
				const prefix = '/uploads/';
				const filename = typeof attachment.url === 'string' && attachment.url.startsWith(prefix) ? attachment.url.slice(prefix.length) : '';
				if (!filename || path.basename(filename) !== filename) throw new HttpError(400, 'The source message has an invalid attachment');
				const extension = path.extname(filename).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
				const newFilename = `${crypto.randomUUID()}${extension}`;
				const sourcePath = path.join(UPLOAD_DIR, filename);
				const destinationPath = path.join(UPLOAD_DIR, newFilename);
				try {
					await fs.copyFile(sourcePath, destinationPath);
				} catch (error) {
					if (error.code === 'ENOENT') throw new HttpError(410, 'A source attachment is no longer available');
					throw error;
				}
				copiedFiles.push(destinationPath);
				attachments.push({ ...attachment.toObject(), url: `${prefix}${newFilename}` });
			}
			forwards.push({
				_id: encryptedForwards.get(String(target._id))?._id || new mongoose.Types.ObjectId(),
				chat: target._id,
				sender: req.user._id,
				content: source.encryptedPayload ? '' : source.content,
				encryptedPayload: encryptedForwards.get(String(target._id))?.encryptedPayload || null,
				attachments,
				forwarded: true,
				createdAt,
				updatedAt: createdAt,
			});
		}

		await Message.insertMany(forwards);
		await Promise.all(orderedTargets.map((target) => Chat.updateOne({ _id: target._id }, { $set: { lastActivityAt: createdAt } })));
	} catch (error) {
		try {
			await Message.deleteMany({ _id: { $in: forwards.map((message) => message._id) } });
		} catch (cleanupError) {
			console.error('Could not remove partially created forwarded messages', cleanupError);
		}
		await Promise.all(copiedFiles.map((filePath) => fs.rm(filePath, { force: true })));
		throw error;
	}

	const messages = forwards.map((message) => toMessageDto(message, req.user._id));
	messages.forEach((message, index) => {
		emitToUser(req.user._id, 'messageSent', message);
		emitToOthers(orderedTargets[index], req.user._id, 'newMessageReceived', message);
	});
	res.status(201).json({ success: true, messages });
});

// POST /api/messages/attachments (multipart: chatId, content?, id?, files[])
const sendAttachments = asyncHandler(async (req, res) => {
	const files = req.files || [];
	let dto;
	try {
		const chat = await requireChatFor(req.body.chatId, req.user._id);
		if (!files.length) throw new HttpError(400, 'Please choose at least one file');
		const attachments = files.map((f) => ({
			url: `/uploads/${f.filename}`,
			name: f.originalname,
			kind: kindOfMime(f.mimetype),
			mimetype: f.mimetype,
			size: f.size,
		}));
		let encryptedPayload = null;
		if (req.body.encryptedPayload) {
			try {
				encryptedPayload = JSON.parse(req.body.encryptedPayload);
			} catch {
				throw new HttpError(400, 'The encrypted attachment caption is invalid');
			}
		}
		({ dto } = await createMessage({
			chat,
			senderId: req.user._id,
			id: req.body.id,
			content: encryptedPayload ? '' : String(req.body.content || '').trim().slice(0, 4000),
			encryptedPayload,
			attachments,
			replyTo: req.body.replyTo,
		}));
	} catch (err) {
		await Promise.all(files.map((file) => fs.rm(file.path, { force: true })));
		throw err;
	}
	res.status(201).json({ success: true, message: dto });
});

module.exports = { listMessages, searchMessages, listStarredMessages, markChatRead, editMessage, deleteMessage, setReaction, setStarred, forwardMessage, sendAttachments };
