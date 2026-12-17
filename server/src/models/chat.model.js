const { Schema, model } = require('mongoose');

// A direct chat uses `pairKey` ("<smallerId>:<largerId>") so a pair has one conversation.
const chatSchema = new Schema(
	{
		type: { type: String, enum: ['direct', 'group'], default: 'direct' },
		name: { type: String, trim: true, maxlength: 60 },
		participants: {
			type: [{ type: Schema.Types.ObjectId, ref: 'User' }],
			validate: {
				validator(participants) {
					if (this.type !== 'group') return participants.length === 2;
					return participants.length >= 1 && participants.length <= 100 && this.name?.trim() && this.admins.length > 0 && this.admins.every((admin) => participants.some((participant) => String(participant) === String(admin)));
				},
				message: 'A group needs a name, one to one hundred members, and at least one member admin',
			},
		},
		admins: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
		pairKey: { type: String, required: true, unique: true },
		// Bumped on every new message: the chat list is sorted by it
		lastActivityAt: { type: Date, default: Date.now },
	},
	{ timestamps: true }
);

chatSchema.index({ participants: 1, lastActivityAt: -1 });

chatSchema.statics.makePairKey = (a, b) => [String(a), String(b)].sort().join(':');
chatSchema.statics.makeGroupKey = (id) => `group:${String(id)}`;

module.exports = model('Chat', chatSchema);
