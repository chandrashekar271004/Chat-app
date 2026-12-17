// Creates demo people and empty direct chats so you can open two browsers and chat right away.
//   npm run seed         (password for every demo account: password123)
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const env = require('../src/config/env');
const User = require('../src/models/user.model');
const Chat = require('../src/models/chat.model');

const PEOPLE = [
	{ name: 'Asha Rao', email: 'asha@example.com' },
	{ name: 'Ben Carter', email: 'ben@example.com' },
	{ name: 'Chitra Nair', email: 'chitra@example.com' },
	{ name: 'Dev Patel', email: 'dev@example.com' },
];

(async () => {
	await mongoose.connect(env.mongoUri);
	const passwordHash = await bcrypt.hash('password123', 10);
	const users = [];
	for (const p of PEOPLE) {
		users.push(await User.findOneAndUpdate({ email: p.email }, { $setOnInsert: { ...p, passwordHash } }, { upsert: true, new: true }));
	}
	const [asha, ben, chitra] = users;

	const ensureChat = async (a, b) => {
		const pairKey = Chat.makePairKey(a._id, b._id);
		await Chat.findOneAndUpdate(
			{ pairKey },
			{ $setOnInsert: { participants: [a._id, b._id], pairKey, lastActivityAt: new Date() } },
			{ upsert: true, new: true }
		);
	};

	await ensureChat(asha, ben);
	await ensureChat(asha, chitra);

	console.log('Seeded demo accounts and empty chats. Password for every demo account: password123');
	await mongoose.disconnect();
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
