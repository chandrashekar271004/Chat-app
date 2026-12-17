const { Schema, model } = require('mongoose');

const encryptionSchema = new Schema(
	{
		version: { type: Number, required: true },
		publicKey: { type: String, required: true },
		encryptedPrivateKey: { type: String, required: true },
		salt: { type: String, required: true },
		iv: { type: String, required: true },
		iterations: { type: Number, required: true },
	},
	{ _id: false }
);

const userSchema = new Schema(
	{
		name: { type: String, required: true, trim: true, maxlength: 60 },
		email: { type: String, required: true, unique: true, lowercase: true, trim: true },
		passwordHash: { type: String, required: true, select: false },
		avatarUrl: { type: String, default: '' },
		about: { type: String, default: 'Hey there! I am using Vedaz Chat.', maxlength: 140 },
		lastSeenAt: { type: Date, default: null },
		encryption: { type: encryptionSchema, default: null, select: false },
	},
	{ timestamps: true }
);

userSchema.index({ name: 'text' });

userSchema.set('toJSON', {
	transform: (_doc, ret) => {
		delete ret.passwordHash;
		delete ret.encryption;
		delete ret.__v;
		return ret;
	},
});

module.exports = model('User', userSchema);
