// The shape of a message on the wire (REST and sockets use the same one)
const toMessageDto = (m, viewerId) => {
	const o = typeof m.toObject === 'function' ? m.toObject() : m;
	const deleted = Boolean(o.deletedAt || o.deletedForEveryone);
	const starred = viewerId !== undefined && (o.starredBy || []).some((id) => String(id?._id || id) === String(viewerId));
	return {
		_id: String(o._id),
		chat: String(o.chat),
		sender: String(o.sender?._id || o.sender),
		content: deleted ? '' : o.content || '',
		encryptedPayload: deleted ? null : o.encryptedPayload || null,
		attachments: deleted ? [] : o.attachments || [],
		reactions: deleted ? [] : (o.reactions || []).map((reaction) => ({ user: String(reaction.user?._id || reaction.user), emoji: reaction.emoji })),
		deleted,
		starred,
		forwarded: Boolean(o.forwarded),
		edited: Boolean(o.editedAt),
		editedAt: o.editedAt || null,
		replyTo: o.replyTo?._id
			? {
					_id: String(o.replyTo._id),
					sender: String(o.replyTo.sender?._id || o.replyTo.sender),
					content: o.replyTo.content || '',
					...(o.replyTo.encryptedPayload ? { encryptedPayload: o.replyTo.encryptedPayload } : {}),
					attachments: o.replyTo.attachments || [],
					deleted: Boolean(o.replyTo.deletedAt || o.replyTo.deleted || o.replyTo.deletedForEveryone),
			  }
			: null,
		type: o.type || 'text',
		systemEvent: o.systemEvent || null,
		status: o.status,
		createdAt: o.createdAt,
	};
};

module.exports = { toMessageDto };
