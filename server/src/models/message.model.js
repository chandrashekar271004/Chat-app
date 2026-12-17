const { Schema, model } = require('mongoose');

const attachmentSchema = new Schema(
	{
		url: { type: String, required: true },
		name: { type: String },
		// image | video | audio | file, so the chat knows how to show it
		kind: { type: String, enum: ['image', 'video', 'audio', 'file'], default: 'file' },
		mimetype: { type: String },
		size: { type: Number },
	},
	{ _id: false }
);

const reactionSchema = new Schema(
	{
		user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
		emoji: { type: String, enum: ['👍', '❤️', '😂', '😮', '😢', '🙏'], required: true },
	},
	{ _id: false }
);

const keyEnvelopeSchema = new Schema(
	{
		recipientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
		iv: { type: String, required: true },
		wrappedKey: { type: String, required: true },
	},
	{ _id: false }
);

const encryptedPayloadSchema = new Schema(
	{
		version: { type: Number, required: true },
		senderPublicKey: { type: String, required: true },
		iv: { type: String, required: true },
		ciphertext: { type: String, required: true },
		envelopes: { type: [keyEnvelopeSchema], required: true },
	},
	{ _id: false }
);

const systemEventSchema = new Schema(
	{
		action: { type: String, enum: ['created', 'renamed', 'added', 'removed', 'left', 'promoted', 'demoted'], required: true },
		actorId: { type: Schema.Types.ObjectId, ref: 'User' },
		targetId: { type: Schema.Types.ObjectId, ref: 'User' },
	},
	{ _id: false }
);

const messageSchema = new Schema(
	{
		chat: { type: Schema.Types.ObjectId, ref: 'Chat', required: true },
		sender: { type: Schema.Types.ObjectId, ref: 'User', required: true },
		content: { type: String, trim: true, maxlength: 4000, default: '' },
		encryptedPayload: { type: encryptedPayloadSchema, default: null },
		attachments: { type: [attachmentSchema], default: [] },
		replyTo: { type: Schema.Types.ObjectId, ref: 'Message', default: null },
		reactions: { type: [reactionSchema], default: [] },
		starredBy: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
		forwarded: { type: Boolean, default: false },
		deliveredTo: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
		readBy: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
		deletedFor: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
		deletedAt: { type: Date, default: null },
		deletedForEveryone: { type: Boolean, default: false },
		editedAt: { type: Date, default: null },
		// Extension point: new kinds of message (reply, system notice, ...) get a new type
		type: { type: String, enum: ['text', 'system'], default: 'text' },
		systemEvent: { type: systemEventSchema, default: null },
		// sent -> delivered (receiver's app has it) -> read (receiver opened the chat)
		status: { type: String, enum: ['sent', 'delivered', 'read'], default: 'sent' },
	},
	{ timestamps: true }
);

messageSchema.index({ chat: 1, createdAt: -1 });
messageSchema.index({ chat: 1, sender: 1, status: 1 });
messageSchema.index({ starredBy: 1, createdAt: -1, _id: -1 });
messageSchema.index({ content: 'text' });

module.exports = model('Message', messageSchema);
