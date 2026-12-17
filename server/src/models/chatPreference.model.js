const { Schema, model } = require('mongoose');

const chatPreferenceSchema = new Schema(
	{
		chat: { type: Schema.Types.ObjectId, ref: 'Chat', required: true },
		user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
		pinned: { type: Boolean, default: false },
		muted: { type: Boolean, default: false },
		archived: { type: Boolean, default: false },
	},
	{ timestamps: true }
);

chatPreferenceSchema.index({ user: 1, chat: 1 }, { unique: true });

module.exports = model('ChatPreference', chatPreferenceSchema);
