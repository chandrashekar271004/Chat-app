const mongoose = require('mongoose');
const Chat = require('../models/chat.model');
const ChatPreference = require('../models/chatPreference.model');
const Message = require('../models/message.model');
const User = require('../models/user.model');
const asyncHandler = require('../utils/asyncHandler');
const HttpError = require('../utils/httpError');
const { isId, requireChatFor, otherParticipant } = require('../utils/chatAccess');
const { emitToUser, isOnline } = require('../socket/realtime');
const { createSystemMessage } = require('../services/messageService');

const partnerFields = 'name avatarUrl about lastSeenAt';
const preferenceFields = ['pinned', 'muted', 'archived'];

const settingsFor = (preference) => ({
	pinned: preference?.pinned ?? false,
	muted: preference?.muted ?? false,
	archived: preference?.archived ?? false,
});

const withPartner = async (chat, viewerId, extra = {}) => {
	const participants = await Promise.all(chat.participants.map(async (participant) => {
		const user = typeof participant.toJSON === 'function' ? participant.toJSON() : participant;
		return { ...user, online: await isOnline(user._id) };
	}));
	const partner = participants.find((participant) => String(participant._id) !== String(viewerId));
	const isGroup = chat.type === 'group';
	return {
		_id: String(chat._id),
		type: chat.type || 'direct',
		name: isGroup ? chat.name : partner?.name,
		partner: isGroup ? null : partner || null,
		participants,
		admins: (chat.admins || []).map(String),
		lastActivityAt: chat.lastActivityAt,
		createdAt: chat.createdAt,
		...extra,
	};
};

// POST /api/chats { userId }: opens the chat with that person, creating it the first time
const accessChat = asyncHandler(async (req, res) => {
	const { userId } = req.body;
	if (!isId(userId)) throw new HttpError(400, 'A valid user id is required');
	if (String(userId) === String(req.user._id)) throw new HttpError(400, "You can't chat with yourself");
	if (!(await User.exists({ _id: userId }))) throw new HttpError(404, 'User not found');

	const pairKey = Chat.makePairKey(req.user._id, userId);
	let created = false;
	let chat = await Chat.findOne({ pairKey });
	if (!chat) {
		try {
			chat = await Chat.create({ participants: [req.user._id, userId], pairKey });
			created = true;
		} catch (err) {
			if (err.code !== 11000) throw err; // both people pressed "new chat" at once: use the one that won
			chat = await Chat.findOne({ pairKey });
		}
	}
	await chat.populate('participants', partnerFields);
	const preference = await ChatPreference.findOne({ chat: chat._id, user: req.user._id }).lean();
	res.status(created ? 201 : 200).json({ success: true, chat: await withPartner(chat, req.user._id, settingsFor(preference)) });
});

// POST /api/chats/group { name, memberIds }: create a group with the current user as its first admin
const createGroup = asyncHandler(async (req, res) => {
	const body = req.body;
	if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.name !== 'string' || !Array.isArray(body.memberIds)) {
		throw new HttpError(400, 'A group name and member list are required');
	}
	const name = body.name.trim();
	const memberIds = body.memberIds;
	if (!name || name.length > 60) throw new HttpError(400, 'Group name must be between 1 and 60 characters');
	if (memberIds.length < 2 || memberIds.length > 99) throw new HttpError(400, 'Choose between 2 and 99 other members');
	if (memberIds.some((id) => typeof id !== 'string' || !isId(id)) || new Set(memberIds).size !== memberIds.length || memberIds.includes(String(req.user._id))) {
		throw new HttpError(400, 'Choose valid, unique members other than yourself');
	}
	const users = await User.find({ _id: { $in: memberIds } });
	if (users.length !== memberIds.length) throw new HttpError(404, 'One or more group members were not found');
	const chat = await Chat.create({
		type: 'group',
		name,
		participants: [req.user._id, ...memberIds],
		admins: [req.user._id],
		pairKey: Chat.makeGroupKey(new mongoose.Types.ObjectId()),
	});
	const { message: systemMessage } = await createSystemMessage({
		chat,
		actorId: req.user._id,
		systemEvent: { action: 'created', actorId: req.user._id },
	});
	chat.lastActivityAt = systemMessage.createdAt;
	await chat.populate('participants', partnerFields);
	chat.participants.forEach((participant) => emitToUser(participant._id, 'groupUpdated', { chatId: String(chat._id) }));
	res.status(201).json({ success: true, chat: await withPartner(chat, req.user._id, { ...settingsFor(null), unreadCount: 0 }) });
});

const updateGroup = asyncHandler(async (req, res) => {
	const chat = await requireChatFor(req.params.chatId, req.user._id);
	if (chat.type !== 'group') throw new HttpError(400, 'This action is only available in group chats');
	const body = req.body;
	if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.action !== 'string') throw new HttpError(400, 'Choose a group action');
	const action = body.action;
	const actorId = String(req.user._id);
	const isAdmin = chat.admins.some((id) => String(id) === actorId);
	const memberId = action === 'leave' ? actorId : body.memberId;
	const target = typeof memberId === 'string' && isId(memberId) ? await User.findById(memberId) : null;
	let systemEvent;
	let removedMemberId = null;

	if (action !== 'leave' && !isAdmin) throw new HttpError(403, 'Only group admins can manage members');
	if (action === 'rename') {
		if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 60) throw new HttpError(400, 'Group name must be between 1 and 60 characters');
		chat.name = body.name.trim();
		systemEvent = { action: 'renamed', actorId: req.user._id };
	} else if (action === 'add') {
		if (!target) throw new HttpError(404, 'Member not found');
		if (chat.participants.some((id) => String(id) === String(target._id))) throw new HttpError(409, 'That person is already in the group');
		if (chat.participants.length >= 100) throw new HttpError(400, 'Groups can have at most 100 members');
		chat.participants.push(target._id);
		systemEvent = { action: 'added', actorId: req.user._id, targetId: target._id };
	} else if (action === 'remove' || action === 'leave') {
		if (!target || !chat.participants.some((id) => String(id) === String(target._id))) throw new HttpError(404, 'Member not found');
		if (action === 'remove' && String(target._id) === actorId) throw new HttpError(400, 'Use leave to remove yourself');
		if (chat.participants.length <= 1) throw new HttpError(400, 'A group must keep at least one member');
		const targetIsAdmin = chat.admins.some((id) => String(id) === String(target._id));
		if (action === 'remove' && targetIsAdmin && chat.admins.length <= 1) throw new HttpError(400, 'Promote another admin before removing the last admin');
		chat.participants.pull(target._id);
		chat.admins.pull(target._id);
		if (action === 'leave' && targetIsAdmin && !chat.admins.length && chat.participants.length) chat.admins.addToSet(chat.participants[0]);
		removedMemberId = String(target._id);
		systemEvent = action === 'leave'
			? { action: 'left', actorId: target._id }
			: { action: 'removed', actorId: req.user._id, targetId: target._id };
	} else if (action === 'promote' || action === 'demote') {
		if (!target || !chat.participants.some((id) => String(id) === String(target._id))) throw new HttpError(404, 'Member not found');
		const targetIsAdmin = chat.admins.some((id) => String(id) === String(target._id));
		if (action === 'promote' && targetIsAdmin) throw new HttpError(409, 'That member is already an admin');
		if (action === 'demote' && !targetIsAdmin) throw new HttpError(409, 'That member is not an admin');
		if (action === 'demote' && chat.admins.length <= 1) throw new HttpError(400, 'A group must keep at least one admin');
		if (action === 'promote') chat.admins.addToSet(target._id);
		else chat.admins.pull(target._id);
		systemEvent = action === 'promote'
			? { action: 'promoted', actorId: req.user._id, targetId: target._id }
			: { action: 'demoted', actorId: req.user._id, targetId: target._id };
	} else {
		throw new HttpError(400, 'Unsupported group action');
	}

	await chat.save();
	const { message: systemMessage } = await createSystemMessage({
		chat,
		actorId: req.user._id,
		systemEvent,
		notifyActor: !removedMemberId || removedMemberId !== actorId,
	});
	chat.lastActivityAt = systemMessage.createdAt;
	if (removedMemberId) emitToUser(removedMemberId, 'groupRemoved', { chatId: String(chat._id) });
	chat.participants.forEach((participantId) => emitToUser(participantId, 'groupUpdated', { chatId: String(chat._id) }));
	if (removedMemberId === actorId) return res.json({ success: true, removed: true });

	await chat.populate('participants', partnerFields);
	res.json({ success: true, chat: await withPartner(chat, req.user._id) });
});

// GET /api/chats: my chats, newest activity first, each with its last message and how many messages I haven't read
const listChats = asyncHandler(async (req, res) => {
	const me = new mongoose.Types.ObjectId(String(req.user._id));
	const chats = await Chat.find({ participants: me }).sort({ lastActivityAt: -1 }).populate('participants', partnerFields);
	if (!chats.length) return res.json({ success: true, chats: [] });

	const chatIds = chats.map((c) => c._id);
	const [latest, unread, preferences] = await Promise.all([
		Message.aggregate([
			{ $match: { chat: { $in: chatIds }, deletedFor: { $ne: me } } },
			{ $sort: { createdAt: -1 } },
			{
				$group: {
					_id: '$chat',
					content: { $first: { $cond: [{ $or: [{ $ifNull: ['$deletedAt', false] }, { $eq: ['$deletedForEveryone', true] }] }, 'This message was deleted', { $cond: [{ $ne: [{ $ifNull: ['$encryptedPayload', null] }, null] }, 'Encrypted message', { $cond: [{ $eq: ['$type', 'system'] }, 'Group update', '$content'] }] }] } },
					encrypted: { $first: { $ne: [{ $ifNull: ['$encryptedPayload', null] }, null] } },
					systemEvent: { $first: '$systemEvent' },
					hasAttachments: { $first: { $and: [{ $eq: [{ $ifNull: ['$deletedAt', null] }, null] }, { $ne: ['$deletedForEveryone', true] }, { $gt: [{ $size: { $ifNull: ['$attachments', []] } }, 0] }] } },
					messageId: { $first: '$_id' },
					type: { $first: '$type' },
					senderId: { $first: '$sender' },
					status: { $first: '$status' },
					createdAt: { $first: '$createdAt' },
				},
			},
		]),
		Message.aggregate([
			{ $match: { chat: { $in: chatIds }, sender: { $ne: me }, status: { $ne: 'read' }, readBy: { $ne: me }, deletedAt: null, deletedForEveryone: { $ne: true }, deletedFor: { $ne: me } } },
			{ $group: { _id: '$chat', count: { $sum: 1 } } },
		]),
		ChatPreference.find({ user: me, chat: { $in: chatIds } }).lean(),
	]);
	const latestBy = new Map(latest.map((m) => [String(m._id), m]));
	const unreadBy = new Map(unread.map((u) => [String(u._id), u.count]));
	const preferencesByChat = new Map(preferences.map((preference) => [String(preference.chat), preference]));
	chats.sort(
		(a, b) =>
			Number(!!preferencesByChat.get(String(b._id))?.pinned) - Number(!!preferencesByChat.get(String(a._id))?.pinned) ||
			new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
	);

	res.json({
		success: true,
		chats: await Promise.all(chats.map(async (chat) => {
			const last = latestBy.get(String(chat._id));
			return withPartner(chat, me, {
				...settingsFor(preferencesByChat.get(String(chat._id))),
				lastMessage: last
					? { _id: String(last.messageId), type: last.type || 'text', content: last.content, encrypted: last.encrypted, systemEvent: last.systemEvent, hasAttachments: last.hasAttachments, senderId: String(last.senderId), status: last.status, createdAt: last.createdAt }
					: null,
				unreadCount: unreadBy.get(String(chat._id)) || 0,
			});
		})),
	});
});

// GET /api/chats/:chatId
const getChat = asyncHandler(async (req, res) => {
	const chat = await requireChatFor(req.params.chatId, req.user._id);
	await chat.populate('participants', partnerFields);
	const preference = await ChatPreference.findOne({ chat: chat._id, user: req.user._id }).lean();
	res.json({ success: true, chat: await withPartner(chat, req.user._id, settingsFor(preference)) });
});

const getEncryptionKeys = asyncHandler(async (req, res) => {
	const chat = await requireChatFor(req.params.chatId, req.user._id);
	const users = await User.find({ _id: { $in: chat.participants } }).select('+encryption').lean();
	res.json({
		success: true,
		keys: users
			.filter((user) => user.encryption?.publicKey)
			.map((user) => ({ userId: String(user._id), publicKey: user.encryption.publicKey })),
		missingUserIds: users.filter((user) => !user.encryption?.publicKey).map((user) => String(user._id)),
	});
});

const updateChatSettings = asyncHandler(async (req, res) => {
	const chat = await requireChatFor(req.params.chatId, req.user._id);
	const entries = Object.entries(req.body || {});
	if (!entries.length || entries.some(([key, value]) => !preferenceFields.includes(key) || typeof value !== 'boolean')) {
		throw new HttpError(400, 'Provide one or more valid boolean chat settings');
	}
	const changes = Object.fromEntries(entries);
	const filter = { chat: chat._id, user: req.user._id };
	let preference;
	try {
		preference = await ChatPreference.findOneAndUpdate(
			filter,
			{ $set: changes, $setOnInsert: { chat: chat._id, user: req.user._id } },
			{ new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
		);
	} catch (error) {
		if (error.code !== 11000) throw error;
		preference = await ChatPreference.findOneAndUpdate(filter, { $set: changes }, { new: true, runValidators: true });
	}
	const settings = settingsFor(preference);
	const payload = { chatId: String(chat._id), ...settings };
	emitToUser(req.user._id, 'chatSettingsUpdated', payload);
	res.json({ success: true, settings });
});

module.exports = { accessChat, createGroup, updateGroup, listChats, getChat, getEncryptionKeys, updateChatSettings, otherParticipant };
