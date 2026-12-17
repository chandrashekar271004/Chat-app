const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { io: connect } = require('socket.io-client');

const proxyUrl = process.env.PROXY_URL?.replace(/\/$/, '');

test('messages and multi-device presence work across Redis-backed instances behind the proxy', { skip: !proxyUrl }, async () => {
	const unique = crypto.randomUUID();
	const request = async (method, path, token, body) => {
		const response = await fetch(`${proxyUrl}/api${path}`, {
			method,
			headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		const payload = await response.json();
		assert.equal(response.ok, true, payload.message || `Request failed with ${response.status}`);
		return payload;
	};
	const [alice, bob] = await Promise.all([
		request('POST', '/auth/register', null, { name: 'D2 Alice', email: `d2-alice-${unique}@test.dev`, password: 'password123' }),
		request('POST', '/auth/register', null, { name: 'D2 Bob', email: `d2-bob-${unique}@test.dev`, password: 'password123' }),
	]);
	const { chat } = await request('POST', '/chats', alice.token, { userId: bob.user._id });
	const encryptionBundle = () => ({
		version: 1,
		publicKey: Buffer.from(JSON.stringify(crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'jwk' }))).toString('base64url'),
		encryptedPrivateKey: crypto.randomBytes(90).toString('base64url'),
		salt: crypto.randomBytes(16).toString('base64url'),
		iv: crypto.randomBytes(12).toString('base64url'),
		iterations: 310000,
	});
	const [aliceEncryption, bobEncryption] = [encryptionBundle(), encryptionBundle()];
	await Promise.all([
		request('PUT', '/users/me/encryption', alice.token, { encryption: aliceEncryption }),
		request('PUT', '/users/me/encryption', bob.token, { encryption: bobEncryption }),
	]);
	const connectAt = (token, instance) =>
		new Promise((resolve, reject) => {
			const socket = connect(proxyUrl, {
				auth: { token },
				query: { instance: String(instance) },
				transports: ['websocket'],
				reconnection: false,
				timeout: 5000,
			});
			socket.once('connect', () => resolve(socket));
			socket.once('connect_error', reject);
		});
	const [aliceSocket, bobRemoteSocket] = await Promise.all([connectAt(alice.token, 1), connectAt(bob.token, 2)]);
	let aliceRemoteSocket;
	let bobLocalSocket;

	try {
		aliceRemoteSocket = await connectAt(alice.token, 2);
		const typingAcks = await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				new Promise((resolve) =>
					(index % 2 ? aliceSocket : aliceRemoteSocket).emit(index % 2 ? 'typing' : 'stopTyping', { chatId: chat._id }, resolve)
				)
			)
		);
		assert.ok(typingAcks.some((ack) => ack.code === 'RATE_LIMITED'));
		assert.ok(typingAcks.every((ack) => ack.ok || typeof ack.error === 'string'));

		const received = new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('cross-instance message was not delivered')), 5000);
			bobRemoteSocket.once('newMessageReceived', (message) => {
				clearTimeout(timer);
				resolve(message);
			});
		});
		const messageId = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
		const encryptedPayload = {
			version: 1,
			senderPublicKey: aliceEncryption.publicKey,
			iv: 'n'.repeat(16),
			ciphertext: 'c'.repeat(23),
			envelopes: [alice.user._id, bob.user._id].map((recipientId) => ({
				recipientId,
				iv: 'e'.repeat(16),
				wrappedKey: 'w'.repeat(64),
			})),
		};
		const ack = await new Promise((resolve) => {
			aliceSocket.emit('newMessage', { chatId: chat._id, encryptedPayload, _id: messageId }, resolve);
		});
		assert.deepEqual(ack, { ok: true });
		const receivedMessage = await received;
		assert.equal(receivedMessage.content, '');
		assert.equal(receivedMessage.encryptedPayload.ciphertext, encryptedPayload.ciphertext);

		let chatState = (await request('GET', `/chats/${chat._id}`, alice.token)).chat;
		assert.equal(chatState.partner.online, true);

		bobLocalSocket = await connectAt(bob.token, 1);
		bobRemoteSocket.disconnect();
		chatState = (await request('GET', `/chats/${chat._id}`, alice.token)).chat;
		assert.equal(chatState.partner.online, true);

		const offline = new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('last-device disconnect did not broadcast offline presence')), 5000);
			aliceSocket.once('isOnline', (event) => {
				clearTimeout(timer);
				resolve(event);
			});
		});
		bobLocalSocket.disconnect();
		assert.equal((await offline).online, false);
		chatState = (await request('GET', `/chats/${chat._id}`, alice.token)).chat;
		assert.equal(chatState.partner.online, false);
	} finally {
		aliceSocket.disconnect();
		aliceRemoteSocket?.disconnect();
		bobRemoteSocket.disconnect();
		bobLocalSocket?.disconnect();
	}
});
