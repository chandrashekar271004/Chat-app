const User = require('../models/user.model');
const Chat = require('../models/chat.model');
const asyncHandler = require('../utils/asyncHandler');
const HttpError = require('../utils/httpError');
const { emitToUser } = require('../socket/realtime');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PBKDF2_ITERATIONS = 310000;

const validateEncryptionBundle = (bundle) => {
	if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) || bundle.version !== 1) {
		throw new HttpError(400, 'A supported encryption key bundle is required');
	}
	const fields = ['publicKey', 'encryptedPrivateKey', 'salt', 'iv'];
	if (fields.some((field) => typeof bundle[field] !== 'string' || bundle[field].length === 0 || bundle[field].length > 8192)) {
		throw new HttpError(400, 'The encryption key bundle is invalid');
	}
	if (!/^[A-Za-z0-9_-]{100,2048}$/.test(bundle.publicKey) || !/^[A-Za-z0-9_-]{100,8192}$/.test(bundle.encryptedPrivateKey)) {
		throw new HttpError(400, 'The encryption key bundle must use base64url data');
	}
	let publicJwk;
	try {
		publicJwk = JSON.parse(Buffer.from(bundle.publicKey, 'base64url').toString('utf8'));
	} catch {
		throw new HttpError(400, 'The encryption public key is invalid');
	}
	if (
		!publicJwk ||
		publicJwk.kty !== 'EC' ||
		publicJwk.crv !== 'P-256' ||
		typeof publicJwk.x !== 'string' ||
		!/^[A-Za-z0-9_-]{43}$/.test(publicJwk.x) ||
		typeof publicJwk.y !== 'string' ||
		!/^[A-Za-z0-9_-]{43}$/.test(publicJwk.y)
	) {
		throw new HttpError(400, 'The encryption public key must be a P-256 key');
	}
	if (!/^[A-Za-z0-9_-]{22}$/.test(bundle.salt) || !/^[A-Za-z0-9_-]{16}$/.test(bundle.iv)) {
		throw new HttpError(400, 'The encryption key bundle has invalid key-derivation parameters');
	}
	return {
		version: 1,
		publicKey: bundle.publicKey,
		encryptedPrivateKey: bundle.encryptedPrivateKey,
		salt: bundle.salt,
		iv: bundle.iv,
		iterations: PBKDF2_ITERATIONS,
	};
};

// People you can start a chat with. GET /api/users?search=ann
const searchUsers = asyncHandler(async (req, res) => {
	const search = String(req.query.search || '').trim().slice(0, 60);
	const filter = { _id: { $ne: req.user._id } };
	if (search) filter.$or = [{ name: { $regex: escapeRegex(search), $options: 'i' } }, { email: search.toLowerCase() }];
	const users = await User.find(filter).sort({ name: 1 }).limit(30);
	res.json({ success: true, users });
});

const updateMe = asyncHandler(async (req, res) => {
	const updates = {};
	if (req.body.name !== undefined) {
		if (typeof req.body.name !== 'string') throw new HttpError(400, 'Name must be text');
		const name = req.body.name.trim();
		if (!name || name.length > 60) throw new HttpError(400, 'Please enter your name (up to 60 characters)');
		updates.name = name;
	}
	if (req.body.about !== undefined) {
		if (typeof req.body.about !== 'string') throw new HttpError(400, 'About must be text');
		const about = req.body.about.trim();
		if (about.length > 140) throw new HttpError(400, 'About must be 140 characters or fewer');
		updates.about = about;
	}
	if (req.file) updates.avatarUrl = `/uploads/${req.file.filename}`;
	if (!Object.keys(updates).length) throw new HttpError(400, 'Update your name, about, or avatar');

	const user = await User.findByIdAndUpdate(req.user._id, { $set: updates }, { new: true, runValidators: true });
	if (!user) throw new HttpError(404, 'User not found');

	const profile = { userId: String(user._id), name: user.name, about: user.about, avatarUrl: user.avatarUrl };
	const chats = await Chat.find({ participants: user._id }, { participants: 1 }).lean();
	const recipients = new Set(chats.flatMap((chat) => chat.participants.map(String).filter((id) => id !== String(user._id))));
	recipients.forEach((id) => emitToUser(id, 'userProfileUpdated', profile));
	res.json({ success: true, user });
});

const getMyEncryption = asyncHandler(async (req, res) => {
	const user = await User.findById(req.user._id).select('+encryption').lean();
	res.json({ success: true, encryption: user?.encryption || null });
});

const setMyEncryption = asyncHandler(async (req, res) => {
	const encryption = validateEncryptionBundle(req.body?.encryption);
	const user = await User.findOneAndUpdate(
		{ _id: req.user._id, encryption: null },
		{ $set: { encryption } },
		{ new: true, projection: { _id: 1 } }
	);
	if (!user) throw new HttpError(409, 'Encryption keys already exist; use the explicit key-reset action to replace them');
	res.status(201).json({ success: true });
});

const resetMyEncryption = asyncHandler(async (req, res) => {
	const encryption = validateEncryptionBundle(req.body?.encryption);
	const user = await User.findByIdAndUpdate(req.user._id, { $set: { encryption } }, { new: true, projection: { _id: 1 } });
	if (!user) throw new HttpError(404, 'User not found');
	res.json({ success: true });
});

module.exports = { searchUsers, updateMe, getMyEncryption, setMyEncryption, resetMyEncryption };
