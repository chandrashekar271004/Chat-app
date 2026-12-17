const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startTestServer } = require('./helpers');
const { UPLOAD_DIR } = require('../src/middleware/upload');
const Message = require('../src/models/message.model');
const env = require('../src/config/env');
const { LIMITS } = require('../src/socket/rateLimiter');

let t, ann, bob, cat, chatId;

before(async () => {
	t = await startTestServer();
	[ann, bob, cat] = [await t.register('Ann'), await t.register('Bob'), await t.register('Cat')];
});
after(() => t.stop());

test('registering twice with the same email is refused; wrong password is refused', async () => {
	const dup = await t.api('POST', '/auth/register', { body: { name: 'Ann', email: 'ann@test.dev', password: 'password123' } });
	assert.equal(dup.status, 409);
	const bad = await t.api('POST', '/auth/login', { body: { email: 'ann@test.dev', password: 'nope-nope-nope' } });
	assert.equal(bad.status, 401);
});

test('routes need a login', async () => {
	assert.equal((await t.api('GET', '/chats')).status, 401);
});

test('opening a chat is idempotent: one chat per pair, whoever opens it', async () => {
	const first = await t.api('POST', '/chats', { token: ann.token, body: { userId: bob.user._id } });
	assert.equal(first.status, 201);
	chatId = first.body.chat._id;
	const again = await t.api('POST', '/chats', { token: bob.token, body: { userId: ann.user._id } });
	assert.equal(again.status, 200);
	assert.equal(again.body.chat._id, chatId);
	assert.equal((await t.api('POST', '/chats', { token: ann.token, body: { userId: ann.user._id } })).status, 400);
});

test('a text message reaches the receiver live, with sent -> delivered -> read ticks for the sender', async () => {
	const [a, b] = [await t.socketFor(ann.token), await t.socketFor(bob.token)];
	const id = '65f000000000000000000001';

	const received = t.waitFor(b, 'newMessageReceived');
	const sent = t.waitFor(a, 'messageSent');
	a.emit('newMessage', { chatId, message: '  hello Bob  ', _id: id });
	const [got, echoed] = await Promise.all([received, sent]);
	assert.equal(got._id, id);
	assert.equal(got.content, 'hello Bob');
	assert.equal(got.sender, ann.user._id);
	assert.equal(echoed._id, id);

	const delivered = t.waitFor(a, 'messages_status');
	b.emit('message_delivered', { chatId, messageIds: [id] });
	assert.deepEqual(await delivered, { chatId, messageIds: [id], status: 'delivered' });

	const read = t.waitFor(a, 'messages_status');
	b.emit('messages_read', { chatId, messageIds: [id] });
	assert.equal((await read).status, 'read');

	// status never goes backwards
	b.emit('message_delivered', { chatId, messageIds: [id] });
	await new Promise((r) => setTimeout(r, 150));
	const { body } = await t.api('GET', `/messages/${chatId}`, { token: ann.token });
	assert.equal(body.messages[0].status, 'read');
});

test('sending the same message id twice stores it once', async () => {
	const a = await t.socketFor(ann.token);
	const a2 = await t.socketFor(ann.token);
	const b = await t.socketFor(bob.token);
	const id = '65f000000000000000000002';
	let delivered = 0;
	const onReceived = () => { delivered += 1; };
	b.on('newMessageReceived', onReceived);
	const ack1 = await new Promise((r) => a.emit('newMessage', { chatId, message: 'twice', _id: id }, r));
	await new Promise((resolve) => setTimeout(resolve, 50));
	const ack2 = await new Promise((r) => a.emit('newMessage', { chatId, message: 'twice', _id: id }, r));
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(ack1.ok && ack2.ok, true);
	assert.equal(delivered, 1);
	const { body } = await t.api('GET', `/messages/${chatId}`, { token: ann.token });
	assert.equal(body.messages.filter((m) => m._id === id).length, 1);

	const opened = await t.api('POST', '/chats', { token: ann.token, body: { userId: cat.user._id } });
	const concurrentChatId = opened.body.chat._id;
	const concurrentId = '65f000000000000000000003';
	const c = await t.socketFor(cat.token);
	let concurrentDelivered = 0;
	const onConcurrentReceived = () => { concurrentDelivered += 1; };
	c.on('newMessageReceived', onConcurrentReceived);
	const sendSameId = (socket) => new Promise((resolve) => socket.emit('newMessage', { chatId: concurrentChatId, message: 'concurrent', _id: concurrentId }, resolve));
	const concurrentAcks = await Promise.all([sendSameId(a), sendSameId(a2)]);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(concurrentAcks.every((ack) => ack.ok), true);
	assert.equal(concurrentDelivered, 1);
	const afterConcurrent = await t.api('GET', `/messages/${concurrentChatId}`, { token: ann.token });
	assert.equal(afterConcurrent.body.messages.filter((message) => message._id === concurrentId).length, 1);
	c.off('newMessageReceived', onConcurrentReceived);
	b.off('newMessageReceived', onReceived);
	b.off('newMessageReceived', onReceived);
});

test('empty, over-long and outsider messages are refused', async () => {
	const c = await t.socketFor(cat.token);
	const empty = await new Promise((r) => c.emit('newMessage', { chatId, message: '   ' }, r));
	assert.equal(empty.ok, false);
	const outsider = await new Promise((r) => c.emit('newMessage', { chatId, message: 'let me in' }, r));
	assert.equal(outsider.ok, false);
	const long = await new Promise((r) => c.emit('newMessage', { chatId, message: 'x'.repeat(4001) }, r));
	assert.equal(long.ok, false);
});

test('an outsider cannot read a chat or its messages', async () => {
	assert.equal((await t.api('GET', `/chats/${chatId}`, { token: cat.token })).status, 404);
	assert.equal((await t.api('GET', `/messages/${chatId}`, { token: cat.token })).status, 404);
	assert.equal((await t.api('PUT', `/messages/read/${chatId}`, { token: cat.token })).status, 404);
});

test('chat list shows the last message and the unread count; marking read clears it', async () => {
	let list = (await t.api('GET', '/chats', { token: bob.token })).body.chats;
	assert.equal(list.length, 1);
	assert.equal(list[0].partner._id, ann.user._id);
	assert.equal(list[0].lastMessage.content, 'twice');
	assert.equal(list[0].unreadCount, 1); // "twice" arrived; "hello Bob" was read
	await t.api('PUT', `/messages/read/${chatId}`, { token: bob.token });
	list = (await t.api('GET', '/chats', { token: bob.token })).body.chats;
	assert.equal(list[0].unreadCount, 0);
});

test('chat preferences are per-user, validated, persistent, and synchronized across that user’s devices', async () => {
	const [firstDevice, secondDevice] = await Promise.all([t.socketFor(ann.token), t.socketFor(ann.token)]);
	const firstUpdate = t.waitFor(firstDevice, 'chatSettingsUpdated');
	const secondUpdate = t.waitFor(secondDevice, 'chatSettingsUpdated');
	const changed = await t.api('PATCH', `/chats/${chatId}/settings`, {
		token: ann.token,
		body: { pinned: true, muted: true },
	});
	assert.equal(changed.status, 200);
	assert.deepEqual(changed.body.settings, { pinned: true, muted: true, archived: false });
	assert.deepEqual(await Promise.all([firstUpdate, secondUpdate]), [
		{ chatId, pinned: true, muted: true, archived: false },
		{ chatId, pinned: true, muted: true, archived: false },
	]);

	const annList = (await t.api('GET', '/chats', { token: ann.token })).body.chats;
	assert.equal(annList[0]._id, chatId);
	assert.deepEqual(
		{ pinned: annList[0].pinned, muted: annList[0].muted, archived: annList[0].archived },
		{ pinned: true, muted: true, archived: false }
	);
	const bobList = (await t.api('GET', '/chats', { token: bob.token })).body.chats;
	assert.deepEqual(
		{ pinned: bobList[0].pinned, muted: bobList[0].muted, archived: bobList[0].archived },
		{ pinned: false, muted: false, archived: false }
	);
	const chat = await t.api('GET', `/chats/${chatId}`, { token: ann.token });
	assert.deepEqual(
		{ pinned: chat.body.chat.pinned, muted: chat.body.chat.muted, archived: chat.body.chat.archived },
		{ pinned: true, muted: true, archived: false }
	);
	const archived = await t.api('PATCH', `/chats/${chatId}/settings`, { token: ann.token, body: { pinned: false, archived: true } });
	assert.deepEqual(archived.body.settings, { pinned: false, muted: true, archived: true });
	const restored = await t.api('PATCH', `/chats/${chatId}/settings`, { token: ann.token, body: { archived: false, muted: false } });
	assert.deepEqual(restored.body.settings, { pinned: false, muted: false, archived: false });

	assert.equal((await t.api('PATCH', `/chats/${chatId}/settings`, { token: cat.token, body: { pinned: true } })).status, 404);
	assert.equal((await t.api('PATCH', `/chats/${chatId}/settings`, { token: ann.token, body: { pinned: 'yes' } })).status, 400);
	assert.equal((await t.api('PATCH', `/chats/${chatId}/settings`, { token: ann.token, body: {} })).status, 400);
});

test('messages can be starred per user and listed, and forwarding checks source and target chat access', async () => {
	const sourcePage = await t.api('GET', `/messages/${chatId}`, { token: ann.token });
	const source = sourcePage.body.messages[0];
	const [firstDevice, secondDevice] = await Promise.all([t.socketFor(ann.token), t.socketFor(ann.token)]);
	const firstStarEvent = t.waitFor(firstDevice, 'messageStarred');
	const secondStarEvent = t.waitFor(secondDevice, 'messageStarred');
	const starred = await t.api('PUT', `/messages/${source._id}/star`, { token: ann.token, body: { starred: true } });
	assert.deepEqual(starred.body, { success: true, starred: true });
	assert.deepEqual(await Promise.all([firstStarEvent, secondStarEvent]), [
		{ chatId, messageId: source._id, starred: true },
		{ chatId, messageId: source._id, starred: true },
	]);
	const annStarred = await t.api('GET', '/messages/starred', { token: ann.token });
	assert.equal(annStarred.body.messages.some((message) => message._id === source._id && message.starred), true);
	const bobStarred = await t.api('GET', '/messages/starred', { token: bob.token });
	assert.equal(bobStarred.body.messages.some((message) => message._id === source._id), false);
	assert.equal((await t.api('PUT', `/messages/${source._id}/star`, { token: bob.token, body: { starred: true } })).status, 200);
	assert.equal((await t.api('GET', '/messages/starred', { token: bob.token })).body.messages.some((message) => message._id === source._id), true);
	assert.equal((await t.api('PUT', `/messages/${source._id}/star`, { token: ann.token, body: { starred: false } })).status, 200);
	assert.equal((await t.api('GET', '/messages/starred', { token: ann.token })).body.messages.some((message) => message._id === source._id), false);
	assert.equal((await t.api('PUT', `/messages/${source._id}/star`, { token: cat.token, body: { starred: true } })).status, 404);

	const targetChat = (await t.api('POST', '/chats', { token: ann.token, body: { userId: cat.user._id } })).body.chat._id;
	const receiver = await t.socketFor(cat.token);
	const forwardedEvent = t.waitFor(receiver, 'newMessageReceived');
	const forwarded = await t.api('POST', `/messages/${source._id}/forward`, { token: ann.token, body: { chatIds: [targetChat] } });
	assert.equal(forwarded.status, 201);
	assert.equal(forwarded.body.messages.length, 1);
	assert.equal(forwarded.body.messages[0].forwarded, true);
	assert.equal((await forwardedEvent)._id, forwarded.body.messages[0]._id);
	const targetMessages = (await t.api('GET', `/messages/${targetChat}`, { token: cat.token })).body.messages;
	assert.equal(targetMessages.find((message) => message._id === forwarded.body.messages[0]._id).forwarded, true);

	const unauthorizedTarget = (await t.api('POST', '/chats', { token: cat.token, body: { userId: bob.user._id } })).body.chat._id;
	assert.equal((await t.api('POST', `/messages/${source._id}/forward`, { token: ann.token, body: { chatIds: [unauthorizedTarget] } })).status, 404);
	assert.equal((await t.api('POST', `/messages/${source._id}/forward`, { token: ann.token, body: { chatIds: [chatId] } })).status, 400);
});

test('forwarding attachments makes independent copies that survive source deletion', async () => {
	const sourceChat = (await t.api('POST', '/chats', { token: ann.token, body: { userId: (await t.register('AttachmentSource')).user._id } })).body.chat._id;
	const targetChat = (await t.api('POST', '/chats', { token: ann.token, body: { userId: cat.user._id } })).body.chat._id;
	const filename = `c5-source-${Date.now()}.txt`;
	const sourcePath = path.join(UPLOAD_DIR, filename);
	await fs.writeFile(sourcePath, 'forward me');
	const source = await Message.create({
		chat: sourceChat,
		sender: ann.user._id,
		content: 'Document caption',
		attachments: [{ url: `/uploads/${filename}`, name: filename, kind: 'file', mimetype: 'text/plain', size: 10 }],
	});
	let copiedPath;
	let forwardedId;
	try {
		const result = await t.api('POST', `/messages/${source._id}/forward`, { token: ann.token, body: { chatIds: [targetChat] } });
		assert.equal(result.status, 201);
		forwardedId = result.body.messages[0]._id;
		const forwardedAttachment = result.body.messages[0].attachments[0];
		assert.notEqual(forwardedAttachment.url, `/uploads/${filename}`);
		copiedPath = path.join(UPLOAD_DIR, path.basename(forwardedAttachment.url));
		assert.equal((await fetch(`${t.url}${forwardedAttachment.url}`)).status, 200);
		assert.equal((await t.api('DELETE', `/messages/${source._id}`, { token: ann.token, body: { mode: 'everyone' } })).status, 200);
		assert.equal((await fetch(`${t.url}/uploads/${filename}`)).status, 404);
		assert.equal((await fetch(`${t.url}${forwardedAttachment.url}`)).status, 200);
	} finally {
		if (forwardedId) await t.api('DELETE', `/messages/${forwardedId}`, { token: ann.token, body: { mode: 'everyone' } });
		await Promise.all([fs.rm(sourcePath, { force: true }), ...(copiedPath ? [fs.rm(copiedPath, { force: true })] : [])]);
	}
});

test('messages come in pages, oldest first, with a "before" cursor', async () => {
	const a = await t.socketFor(ann.token);
	for (let i = 1; i <= 5; i++) await new Promise((r) => a.emit('newMessage', { chatId, message: `m${i}` }, r));
	const page1 = (await t.api('GET', `/messages/${chatId}?limit=3`, { token: ann.token })).body;
	assert.deepEqual(page1.messages.map((m) => m.content), ['m3', 'm4', 'm5']);
	assert.equal(page1.hasMore, true);
	const page2 = (await t.api('GET', `/messages/${chatId}?limit=3&before=${page1.messages[0]._id}`, { token: ann.token })).body;
	assert.deepEqual(page2.messages.map((m) => m.content), ['twice', 'm1', 'm2']);
	assert.equal(page2.hasMore, true);
	const page3 = (await t.api('GET', `/messages/${chatId}?limit=3&before=${page2.messages[0]._id}`, { token: ann.token })).body;
	assert.deepEqual(page3.messages.map((m) => m.content), ['hello Bob']);
	assert.equal(page3.hasMore, false);
});

test('message search finds older matches, paginates newest-first, and excludes hidden/deleted messages', async () => {
	await Message.init();
	const baseTime = Date.now() - 4 * 24 * 60 * 60 * 1000;
	const fixtures = [
		{ content: 'b5archiveonly older searchable message', createdAt: new Date(baseTime) },
		...Array.from({ length: 5 }, (_, i) => ({
			content: `b5paginationtoken result ${i + 1}`,
			createdAt: new Date(baseTime + (i + 1) * 1000),
		})),
		{
			content: 'b5paginationtoken hidden result',
			createdAt: new Date(baseTime + 6000),
			deletedFor: [ann.user._id],
		},
		{
			content: 'b5paginationtoken deleted result',
			createdAt: new Date(baseTime + 7000),
			deletedAt: new Date(baseTime + 7000),
			deletedForEveryone: true,
		},
	];
	await Message.insertMany(fixtures.map((fixture) => ({
		chat: chatId,
		sender: ann.user._id,
		...fixture,
	})));

	const latestPage = await t.api('GET', `/messages/${chatId}?limit=2`, { token: ann.token });
	assert.equal(latestPage.body.messages.some((message) => message.content.includes('b5archiveonly')), false);
	const olderSearch = await t.api('GET', `/messages/${chatId}/search?q=b5archiveonly`, { token: ann.token });
	assert.deepEqual(Object.keys(olderSearch.body).sort(), ['hasMore', 'messages']);
	assert.equal(olderSearch.status, 200);
	assert.deepEqual(olderSearch.body.messages.map((message) => message.content), ['b5archiveonly older searchable message']);
	assert.equal(olderSearch.body.hasMore, false);

	const page1 = await t.api('GET', `/messages/${chatId}/search?q=b5paginationtoken&limit=2`, { token: ann.token });
	assert.equal(page1.status, 200);
	assert.deepEqual(page1.body.messages.map((message) => message.content), ['b5paginationtoken result 5', 'b5paginationtoken result 4']);
	assert.equal(page1.body.hasMore, true);
	const page2 = await t.api('GET', `/messages/${chatId}/search?q=b5paginationtoken&limit=2&before=${page1.body.messages[1]._id}`, { token: ann.token });
	assert.deepEqual(page2.body.messages.map((message) => message.content), ['b5paginationtoken result 3', 'b5paginationtoken result 2']);
	assert.equal(page2.body.hasMore, true);
	const page3 = await t.api('GET', `/messages/${chatId}/search?q=b5paginationtoken&limit=2&before=${page2.body.messages[1]._id}`, { token: ann.token });
	assert.deepEqual(page3.body.messages.map((message) => message.content), ['b5paginationtoken result 1']);
	assert.equal(page3.body.hasMore, false);
});

test('message search rejects invalid queries and chat outsiders', async () => {
	assert.equal((await t.api('GET', `/messages/${chatId}/search`, { token: ann.token })).status, 400);
	assert.equal((await t.api('GET', `/messages/${chatId}/search?q=%20%20`, { token: ann.token })).status, 400);
	assert.equal((await t.api('GET', `/messages/${chatId}/search?q=valid&limit=0`, { token: ann.token })).status, 400);
	assert.equal((await t.api('GET', `/messages/${chatId}/search?q=valid`, { token: cat.token })).status, 404);
	assert.equal((await t.api('GET', `/messages/${chatId}/search?q=valid`)).status, 401);
});

test('replies include a quote for text and attachment messages and reject a target from another chat', async () => {
	const { body: existing } = await t.api('GET', `/messages/${chatId}`, { token: ann.token });
	const original = existing.messages[0];
	assert.ok(original);
	const [a, b] = [await t.socketFor(ann.token), await t.socketFor(bob.token)];
	const received = t.waitFor(b, 'newMessageReceived');
	const replyId = '65f000000000000000000010';
	const ackPromise = new Promise((resolve) => a.emit('newMessage', { chatId, message: 'A reply', _id: replyId, replyTo: original._id }, resolve));
	const [reply, ack] = await Promise.all([received, ackPromise]);
	assert.equal(ack.ok, true, ack.error);
	assert.deepEqual(reply.replyTo, {
		_id: original._id,
		sender: original.sender,
		content: original.content,
		attachments: original.attachments,
		deleted: false,
	});

	const form = new FormData();
	form.append('chatId', chatId);
	form.append('replyTo', original._id);
	form.append('files', new Blob(['reply attachment'], { type: 'text/plain' }), 'reply.txt');
	const receivedAttachment = t.waitFor(b, 'newMessageReceived');
	const attachmentResponse = await fetch(`${t.url}/api/messages/attachments`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${ann.token}` },
		body: form,
	});
	assert.equal(attachmentResponse.status, 201);
	const attachmentMessage = await receivedAttachment;
	const attachmentBody = await attachmentResponse.json();
	const attachmentPath = path.join(UPLOAD_DIR, path.basename(attachmentBody.message.attachments[0].url));
	try {
		assert.equal(attachmentMessage.replyTo._id, original._id);
		assert.equal(attachmentMessage.replyTo.content, original.content);
	} finally {
		await fs.rm(attachmentPath, { force: true });
	}

	const otherChat = await t.api('POST', '/chats', { token: ann.token, body: { userId: cat.user._id } });
	const foreignId = '65f000000000000000000011';
	const foreignAck = await new Promise((resolve) => a.emit('newMessage', { chatId: otherChat.body.chat._id, message: 'Foreign target', _id: foreignId }, resolve));
	assert.equal(foreignAck.ok, true);
	const invalidReply = await new Promise((resolve) => a.emit('newMessage', { chatId, message: 'Invalid reply', replyTo: foreignId }, resolve));
	assert.deepEqual(invalidReply, { ok: false, error: 'Reply target must belong to this chat' });

	const uploadsBefore = new Set(await fs.readdir(UPLOAD_DIR));
	const invalidAttachment = new FormData();
	invalidAttachment.append('chatId', chatId);
	invalidAttachment.append('replyTo', foreignId);
	invalidAttachment.append('files', new Blob(['invalid reply attachment'], { type: 'text/plain' }), 'invalid-reply.txt');
	const invalidAttachmentResponse = await fetch(`${t.url}/api/messages/attachments`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${ann.token}` },
		body: invalidAttachment,
	});
	assert.equal(invalidAttachmentResponse.status, 400);
	const uploadsAfter = await fs.readdir(UPLOAD_DIR);
	assert.deepEqual(uploadsAfter.filter((filename) => !uploadsBefore.has(filename)), []);

	const { body: loaded } = await t.api('GET', `/messages/${chatId}`, { token: ann.token });
	assert.equal(loaded.messages.find((message) => message._id === replyId).replyTo.content, original.content);
});

test('message reactions update live for both people, can be changed or removed, and persist', async () => {
	const [a, b] = [await t.socketFor(ann.token), await t.socketFor(bob.token)];
	const messageId = '65f000000000000000000012';
	const ack = await new Promise((resolve) => a.emit('newMessage', { chatId, message: 'React to this', _id: messageId }, resolve));
	assert.equal(ack.ok, true);

	const update = async (emoji) => {
		const fromAnn = t.waitFor(a, 'messageReactionsUpdated');
		const fromBob = t.waitFor(b, 'messageReactionsUpdated');
		const response = await t.api('PUT', `/messages/${messageId}/reactions`, { token: bob.token, body: { emoji } });
		const [eventAnn, eventBob] = await Promise.all([fromAnn, fromBob]);
		assert.deepEqual(eventAnn, eventBob);
		assert.equal(eventAnn.messageId, messageId);
		assert.equal(eventAnn.chatId, chatId);
		assert.deepEqual(response.body.reactions, eventAnn.reactions);
		return response;
	};

	let response = await update('👍');
	assert.equal(response.status, 200);
	assert.deepEqual(response.body.reactions, [{ user: bob.user._id, emoji: '👍' }]);
	response = await update('❤️');
	assert.deepEqual(response.body.reactions, [{ user: bob.user._id, emoji: '❤️' }]);

	const { body: loaded } = await t.api('GET', `/messages/${chatId}`, { token: ann.token });
	assert.deepEqual(loaded.messages.find((message) => message._id === messageId).reactions, response.body.reactions);
	assert.equal((await t.api('PUT', `/messages/${messageId}/reactions`, { token: ann.token, body: { emoji: 'not-an-emoji' } })).status, 400);
	assert.equal((await t.api('PUT', `/messages/${messageId}/reactions`, { token: ann.token, body: {} })).status, 400);
	const nullBody = await fetch(`${t.url}/api/messages/${messageId}/reactions`, { method: 'PUT', headers: { Authorization: `Bearer ${ann.token}`, 'Content-Type': 'application/json' }, body: 'null' });
	assert.equal(nullBody.status, 400);
	assert.equal((await t.api('PUT', `/messages/${messageId}/reactions`, { token: cat.token, body: { emoji: '👍' } })).status, 404);
	assert.equal((await update(null)).status, 200);
	const { body: afterRemoval } = await t.api('GET', `/messages/${chatId}`, { token: bob.token });
	assert.deepEqual(afterRemoval.messages.find((message) => message._id === messageId).reactions, []);
});

test('delete for me hides a message only from that user and broadcasts to their other apps', async () => {
	const [a, b] = [await t.socketFor(ann.token), await t.socketFor(bob.token)];
	const messageId = '65f000000000000000000020';
	const ack = await new Promise((resolve) => a.emit('newMessage', { chatId, message: 'Hide only for Bob', _id: messageId }, resolve));
	assert.equal(ack.ok, true);

	const eventPromise = t.waitFor(b, 'messageDeleted');
	const response = await t.api('DELETE', `/messages/${messageId}`, { token: bob.token, body: { mode: 'me' } });
	const event = await eventPromise;
	assert.equal(response.status, 200);
	assert.deepEqual(event, { chatId, messageId, mode: 'me', userId: bob.user._id });

	const [annPage, bobPage] = await Promise.all([
		t.api('GET', `/messages/${chatId}`, { token: ann.token }),
		t.api('GET', `/messages/${chatId}`, { token: bob.token }),
	]);
	assert.ok(annPage.body.messages.some((message) => message._id === messageId));
	assert.equal(bobPage.body.messages.some((message) => message._id === messageId), false);
	const [annChats, bobChats] = await Promise.all([t.api('GET', '/chats', { token: ann.token }), t.api('GET', '/chats', { token: bob.token })]);
	assert.equal(annChats.body.chats.find((chat) => chat._id === chatId).lastMessage._id, messageId);
	assert.notEqual(bobChats.body.chats.find((chat) => chat._id === chatId).lastMessage._id, messageId);
	assert.equal((await t.api('DELETE', `/messages/${messageId}`, { token: cat.token, body: { mode: 'me' } })).status, 404);
	assert.equal((await t.api('DELETE', '/messages/not-an-id', { token: ann.token, body: { mode: 'me' } })).status, 400);
});

test('delete for everyone is sender-only, within 15 minutes, live, persistent, and removes attachment files', async () => {
	const [a, b] = [await t.socketFor(ann.token), await t.socketFor(bob.token)];
	const form = new FormData();
	form.append('chatId', chatId);
	form.append('files', new Blob(['delete me'], { type: 'text/plain' }), 'delete-me.txt');
	const newMessage = t.waitFor(b, 'newMessageReceived');
	const uploadResponse = await fetch(`${t.url}/api/messages/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${ann.token}` }, body: form });
	assert.equal(uploadResponse.status, 201);
	const uploaded = (await uploadResponse.json()).message;
	await newMessage;
	const attachmentPath = path.join(UPLOAD_DIR, path.basename(uploaded.attachments[0].url));
	assert.equal((await fetch(`${t.url}${uploaded.attachments[0].url}`)).status, 200);

	const unreadBefore = (await t.api('GET', '/chats', { token: bob.token })).body.chats.find((chat) => chat._id === chatId).unreadCount;
	assert.equal((await t.api('DELETE', `/messages/${uploaded._id}`, { token: bob.token, body: { mode: 'everyone' } })).status, 403);
	const [fromAnn, fromBob] = [t.waitFor(a, 'messageDeleted'), t.waitFor(b, 'messageDeleted')];
	const deletedResponse = await t.api('DELETE', `/messages/${uploaded._id}`, { token: ann.token, body: { mode: 'everyone' } });
	const [eventAnn, eventBob] = await Promise.all([fromAnn, fromBob]);
	assert.equal(deletedResponse.status, 200);
	assert.deepEqual(eventAnn, eventBob);
	assert.equal(eventAnn.mode, 'everyone');
	assert.equal(eventAnn.messageId, uploaded._id);
	assert.equal(Number.isFinite(Date.parse(eventAnn.deletedAt)), true);
	assert.equal((await fetch(`${t.url}${uploaded.attachments[0].url}`)).status, 404);

	const [annPage, bobPage, bobChats] = await Promise.all([
		t.api('GET', `/messages/${chatId}`, { token: ann.token }),
		t.api('GET', `/messages/${chatId}`, { token: bob.token }),
		t.api('GET', '/chats', { token: bob.token }),
	]);
	for (const page of [annPage.body, bobPage.body]) {
		const deleted = page.messages.find((message) => message._id === uploaded._id);
		assert.equal(deleted.deleted, true);
		assert.equal(deleted.content, '');
		assert.deepEqual(deleted.attachments, []);
		assert.deepEqual(deleted.reactions, []);
	}
	const chat = bobChats.body.chats.find((item) => item._id === chatId);
	assert.equal(chat.lastMessage.content, 'This message was deleted');
	assert.equal(chat.unreadCount, unreadBefore - 1);
	assert.equal((await t.api('PUT', `/messages/${uploaded._id}/reactions`, { token: bob.token, body: { emoji: '👍' } })).status, 400);
	const replyId = '65f000000000000000000022';
	const replyReceived = t.waitFor(a, 'newMessageReceived');
	const replyAck = new Promise((resolve) => b.emit('newMessage', { chatId, message: 'Replying to a deleted message', _id: replyId, replyTo: uploaded._id }, resolve));
	const [reply, ack] = await Promise.all([replyReceived, replyAck]);
	assert.equal(ack.ok, true);
	assert.equal(reply.replyTo.deleted, true);
	assert.equal(reply.replyTo.content, '');

	const expiredId = '65f000000000000000000021';
	const expiredAck = await new Promise((resolve) => a.emit('newMessage', { chatId, message: 'Too old to delete for everyone', _id: expiredId }, resolve));
	assert.equal(expiredAck.ok, true);
	await Message.collection.updateOne({ _id: (await Message.findById(expiredId))._id }, { $set: { createdAt: new Date(Date.now() - 16 * 60 * 1000) } });
	assert.equal((await t.api('DELETE', `/messages/${expiredId}`, { token: ann.token, body: { mode: 'everyone' } })).status, 403);
	assert.equal((await t.api('DELETE', `/messages/${expiredId}`, { token: ann.token, body: {} })).status, 400);

	try {
		assert.deepEqual((await Message.findById(uploaded._id).lean()).attachments, []);
	} finally {
		await fs.rm(attachmentPath, { force: true });
	}
});

test('message edits are live, persist after reload, update the chat preview, and enforce sender and time limits', async () => {
	const [a, b] = [await t.socketFor(ann.token), await t.socketFor(bob.token)];
	const messageId = '65f000000000000000000030';
	const ack = await new Promise((resolve) => a.emit('newMessage', { chatId, message: 'Original text', _id: messageId }, resolve));
	assert.equal(ack.ok, true);

	const [eventAnn, eventBob] = [t.waitFor(a, 'messageEdited'), t.waitFor(b, 'messageEdited')];
	const response = await t.api('PATCH', `/messages/${messageId}`, { token: ann.token, body: { content: '  Updated text  ' } });
	const [updatedAnn, updatedBob] = await Promise.all([eventAnn, eventBob]);
	assert.equal(response.status, 200);
	assert.deepEqual(updatedAnn, updatedBob);
	assert.equal(updatedAnn._id, messageId);
	assert.equal(updatedAnn.content, 'Updated text');
	assert.equal(updatedAnn.edited, true);
	assert.equal(Number.isFinite(Date.parse(updatedAnn.editedAt)), true);

	assert.equal((await t.api('PATCH', `/messages/${messageId}`, { token: bob.token, body: { content: 'Impersonated edit' } })).status, 403);
	assert.equal((await t.api('PATCH', `/messages/${messageId}`, { token: cat.token, body: { content: 'Outsider edit' } })).status, 404);
	assert.equal((await t.api('PATCH', `/messages/${messageId}`, { token: ann.token, body: { content: '   ' } })).status, 400);
	assert.equal((await t.api('PATCH', `/messages/${messageId}`, { token: ann.token, body: { content: 'x'.repeat(4001) } })).status, 400);
	assert.equal((await t.api('PATCH', '/messages/not-an-id', { token: ann.token, body: { content: 'Invalid id' } })).status, 400);

	const [page, chats] = await Promise.all([
		t.api('GET', `/messages/${chatId}`, { token: bob.token }),
		t.api('GET', '/chats', { token: bob.token }),
	]);
	assert.equal(page.body.messages.find((message) => message._id === messageId).content, 'Updated text');
	assert.equal(page.body.messages.find((message) => message._id === messageId).edited, true);
	assert.equal(chats.body.chats.find((chat) => chat._id === chatId).lastMessage.content, 'Updated text');

	const expiredId = '65f000000000000000000031';
	const expiredAck = await new Promise((resolve) => a.emit('newMessage', { chatId, message: 'Expired edit', _id: expiredId }, resolve));
	assert.equal(expiredAck.ok, true);
	await Message.collection.updateOne({ _id: (await Message.findById(expiredId))._id }, { $set: { createdAt: new Date(Date.now() - 16 * 60 * 1000) } });
	assert.equal((await t.api('PATCH', `/messages/${expiredId}`, { token: ann.token, body: { content: 'Too late' } })).status, 403);
});

test('typing is passed to the other person only', async () => {
	const [a, b] = [await t.socketFor(ann.token), await t.socketFor(bob.token)];
	const typing = t.waitFor(b, 'typing');
	a.emit('typing', { chatId });
	assert.deepEqual(await typing, { chatId, senderId: ann.user._id });
});

test('socket message and typing floods are throttled per user without slowing normal bursts', async () => {
	const [flooder, typingFlooder, recipient, regular] = await Promise.all([
		t.register('Flooder'),
		t.register('TypingFlooder'),
		t.register('FloodRecipient'),
		t.register('RegularSender'),
	]);
	const floodChat = (await t.api('POST', '/chats', { token: flooder.token, body: { userId: recipient.user._id } })).body.chat._id;
	const typingChat = (await t.api('POST', '/chats', { token: typingFlooder.token, body: { userId: recipient.user._id } })).body.chat._id;
	const regularChat = (await t.api('POST', '/chats', { token: regular.token, body: { userId: recipient.user._id } })).body.chat._id;
	const [floodSocketA, floodSocketB, typingFloodSocket, regularSocket, receiverSocket] = await Promise.all([
		t.socketFor(flooder.token),
		t.socketFor(flooder.token),
		t.socketFor(typingFlooder.token),
		t.socketFor(regular.token),
		t.socketFor(recipient.token),
	]);
	const emitAck = (socket, event, payload) => new Promise((resolve) => socket.emit(event, payload, resolve));
	const startedAt = Date.now();
	const floodAcks = await Promise.all(
		Array.from({ length: 1000 }, (_, index) =>
			emitAck(index % 2 ? floodSocketA : floodSocketB, 'newMessage', {
				chatId: floodChat,
				_id: crypto.randomBytes(12).toString('hex'),
				message: `burst ${index}`,
			})
		)
	);
	const elapsedMs = Date.now() - startedAt;
	const accepted = floodAcks.filter((ack) => ack.ok).length;
	assert.ok(accepted <= LIMITS.message.capacity + Math.ceil(elapsedMs / 1000) + 1, `accepted ${accepted} messages in ${elapsedMs}ms`);
	assert.ok(floodAcks.some((ack) => ack.code === 'RATE_LIMITED'));
	assert.ok(floodAcks.some((ack) => ack.code === 'SPAM_GUARD'));
	assert.equal(await Message.countDocuments({ chat: floodChat }), accepted);

	const regularAcks = await Promise.all(
		Array.from({ length: 8 }, (_, index) =>
			emitAck(regularSocket, 'newMessage', {
				chatId: regularChat,
				_id: crypto.randomBytes(12).toString('hex'),
				message: `normal ${index}`,
			})
		)
	);
	assert.ok(regularAcks.every((ack) => ack.ok));

	const invalidTyping = await emitAck(regularSocket, 'typing', { chatId: 'not-a-chat' });
	assert.deepEqual(invalidTyping, { ok: false, code: 'CHAT_NOT_FOUND', error: 'Chat not found' });
	const regularTypingAcks = await Promise.all([
		emitAck(regularSocket, 'typing', { chatId: regularChat }),
		emitAck(regularSocket, 'stopTyping', { chatId: regularChat }),
		emitAck(regularSocket, 'typing', { chatId: regularChat }),
		emitAck(regularSocket, 'stopTyping', { chatId: regularChat }),
	]);
	assert.ok(regularTypingAcks.every((ack) => ack.ok));

	const typingFlood = await Promise.all(
		Array.from({ length: 100 }, (_, index) =>
			emitAck(typingFloodSocket, index % 2 ? 'typing' : 'stopTyping', { chatId: typingChat })
		)
	);
	assert.ok(typingFlood.some((ack) => ack.code === 'RATE_LIMITED'));
	assert.ok(typingFlood.some((ack) => ack.code === 'SPAM_GUARD'));
	assert.ok(typingFlood.every((ack) => typeof ack.ok === 'boolean' && (ack.ok || typeof ack.error === 'string')));

	const visibleTyping = new Promise((resolve, reject) => {
		const onTyping = (event) => {
			if (event.chatId !== regularChat) return;
			clearTimeout(timer);
			receiverSocket.off('typing', onTyping);
			resolve(event);
		};
		const timer = setTimeout(() => {
			receiverSocket.off('typing', onTyping);
			reject(new Error('timed out waiting for regular typing event'));
		}, 3000);
		receiverSocket.on('typing', onTyping);
	});
	const acceptedTyping = await emitAck(regularSocket, 'typing', { chatId: regularChat });
	assert.equal(acceptedTyping.ok, true);
	assert.equal((await visibleTyping).chatId, regularChat);
});

test('group chats fan out messages, enforce admin actions, and wait for every member to read', async () => {
	const outsider = await t.register('Outsider');
	assert.equal((await t.api('POST', '/chats/group', { token: ann.token, body: { name: 'Too small', memberIds: [bob.user._id] } })).status, 400);
	const [a, b, c, outsiderSocket] = await Promise.all([ann, bob, cat, outsider].map((person) => t.socketFor(person.token)));
	const createdByBob = t.waitFor(b, 'newMessageReceived');
	const createdByCat = t.waitFor(c, 'newMessageReceived');
	const created = await t.api('POST', '/chats/group', { token: ann.token, body: { name: 'Project team', memberIds: [bob.user._id, cat.user._id] } });
	assert.equal(created.status, 201);
	const groupId = created.body.chat._id;
	assert.equal(created.body.chat.type, 'group');
	assert.equal(created.body.chat.name, 'Project team');
	assert.deepEqual(created.body.chat.admins, [ann.user._id]);
	assert.equal(created.body.chat.participants.length, 3);
	assert.equal((await createdByBob).type, 'system');
	assert.equal((await createdByCat).type, 'system');
	assert.equal((await t.api('GET', `/chats/${groupId}`, { token: outsider.token })).status, 404);
	assert.equal((await t.api('PATCH', `/chats/${groupId}/group`, { token: bob.token, body: { action: 'rename', name: 'Not allowed' } })).status, 403);

	const messageId = '65f000000000000000000050';
	const receivedByBob = t.waitFor(b, 'newMessageReceived');
	const receivedByCat = t.waitFor(c, 'newMessageReceived');
	const ack = new Promise((resolve) => a.emit('newMessage', { chatId: groupId, message: 'Group hello', _id: messageId }, resolve));
	const [messageBob, messageCat, messageAck] = await Promise.all([receivedByBob, receivedByCat, ack]);
	assert.equal(messageAck.ok, true);
	assert.equal(messageBob._id, messageId);
	assert.equal(messageCat._id, messageId);

	assert.equal((await t.api('PUT', `/messages/read/${groupId}`, { token: bob.token })).status, 200);
	let stored = await Message.findById(messageId).lean();
	assert.equal(String(stored.readBy[0]), bob.user._id);
	assert.notEqual(stored.status, 'read');
	assert.equal((await t.api('GET', '/chats', { token: bob.token })).body.chats.find((item) => item._id === groupId).unreadCount, 0);

	const readStatus = new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			a.off('messages_status', onStatus);
			reject(new Error('timed out waiting for the group read receipt'));
		}, 3000);
		const onStatus = (event) => {
			if (event.chatId !== groupId || event.status !== 'read' || !event.messageIds.includes(messageId)) return;
			clearTimeout(timer);
			a.off('messages_status', onStatus);
			resolve(event);
		};
		a.on('messages_status', onStatus);
	});
	assert.equal((await t.api('PUT', `/messages/read/${groupId}`, { token: cat.token })).status, 200);
	assert.ok((await readStatus).messageIds.includes(messageId));
	stored = await Message.findById(messageId).lean();
	assert.equal(stored.status, 'read');
	assert.ok(stored.readBy.map(String).includes(cat.user._id));
	assert.equal((await t.api('GET', '/chats', { token: cat.token })).body.chats.find((item) => item._id === groupId).unreadCount, 0);

	assert.equal((await t.api('PATCH', `/chats/${groupId}/group`, { token: ann.token, body: { action: 'rename', name: 'Project team 2' } })).status, 200);
	assert.equal((await t.api('PATCH', `/chats/${groupId}/group`, { token: ann.token, body: { action: 'promote', memberId: bob.user._id } })).status, 200);
	assert.equal((await t.api('PATCH', `/chats/${groupId}/group`, { token: ann.token, body: { action: 'add', memberId: outsider.user._id } })).status, 200);
	assert.equal((await t.api('GET', `/chats/${groupId}`, { token: outsider.token })).status, 200);
	const removedFromGroup = t.waitFor(outsiderSocket, 'groupRemoved');
	assert.equal((await t.api('PATCH', `/chats/${groupId}/group`, { token: bob.token, body: { action: 'remove', memberId: outsider.user._id } })).status, 200);
	assert.equal((await removedFromGroup).chatId, groupId);
	assert.equal((await t.api('GET', `/chats/${groupId}`, { token: outsider.token })).status, 404);
});

test('last seen is broadcast and stored when the final app disconnects', async () => {
	const watcher = await t.register('Watcher');
	const person = await t.register('Presence');
	const opened = await t.api('POST', '/chats', { token: watcher.token, body: { userId: person.user._id } });
	const presenceChatId = opened.body.chat._id;
	const watcherSocket = await t.socketFor(watcher.token);
	const [firstApp, secondApp] = await Promise.all([t.socketFor(person.token), t.socketFor(person.token)]);

	firstApp.disconnect();
	await new Promise((resolve) => setTimeout(resolve, 100));
	const offline = t.waitFor(watcherSocket, 'isOnline');
	secondApp.disconnect();
	const event = await offline;

	assert.equal(event.userId, person.user._id);
	assert.equal(event.online, false);
	assert.ok(Number.isFinite(Date.parse(event.lastSeenAt)));
	const { body } = await t.api('GET', '/chats', { token: watcher.token });
	const chat = body.chats.find((item) => item._id === presenceChatId);
	assert.equal(new Date(chat.partner.lastSeenAt).toISOString(), event.lastSeenAt);
});

test('profile updates validate fields, safely upload avatars, and reach chat partners live', async () => {
	assert.equal((await t.api('PATCH', '/users/me', { token: ann.token, body: { name: '   ' } })).status, 400);
	assert.equal((await t.api('PATCH', '/users/me', { body: { name: 'No login' } })).status, 401);

	const receiver = await t.socketFor(bob.token);
	const updateEvent = t.waitFor(receiver, 'userProfileUpdated');
	const form = new FormData();
	form.append('name', 'Ann Updated');
	form.append('about', 'Available to chat');
	form.append('avatar', new Blob(['avatar image'], { type: 'image/png' }), 'avatar.png');
	const response = await fetch(`${t.url}/api/users/me`, { method: 'PATCH', headers: { Authorization: `Bearer ${ann.token}` }, body: form });
	assert.equal(response.status, 200);
	const { user } = await response.json();
	const event = await updateEvent;
	assert.equal(user.name, 'Ann Updated');
	assert.equal(user.about, 'Available to chat');
	assert.equal(user.avatarUrl, event.avatarUrl);
	assert.deepEqual(event, { userId: ann.user._id, name: 'Ann Updated', about: 'Available to chat', avatarUrl: user.avatarUrl });

	const avatarPath = path.join(UPLOAD_DIR, path.basename(user.avatarUrl));
	try {
		assert.equal((await fetch(`${t.url}${user.avatarUrl}`)).status, 200);
		const { body } = await t.api('GET', '/chats', { token: bob.token });
		const partner = body.chats.find((chat) => chat._id === chatId).partner;
		assert.equal(partner.name, user.name);
		assert.equal(partner.avatarUrl, user.avatarUrl);

		const svgForm = new FormData();
		svgForm.append('name', 'Ann Updated');
		svgForm.append('avatar', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'avatar.svg');
		const svgResponse = await fetch(`${t.url}/api/users/me`, { method: 'PATCH', headers: { Authorization: `Bearer ${ann.token}` }, body: svgForm });
		assert.equal(svgResponse.status, 400);
	} finally {
		await fs.rm(avatarPath, { force: true });
	}
});

test('attachments: upload, share, and refuse a file a browser could run', async () => {
	const b = await t.socketFor(bob.token);
	const form = new FormData();
	form.append('chatId', chatId);
	form.append('files', new Blob(['hello'], { type: 'text/plain' }), 'notes.txt');
	const received = t.waitFor(b, 'newMessageReceived');
	const res = await fetch(`${t.url}/api/messages/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${ann.token}` }, body: form });
	assert.equal(res.status, 201);
	const msg = await received;
	assert.equal(msg.attachments[0].name, 'notes.txt');
	assert.equal(msg.attachments[0].kind, 'file');
	assert.equal((await fetch(`${t.url}${msg.attachments[0].url}`)).status, 200);

	const evil = new FormData();
	evil.append('chatId', chatId);
	evil.append('files', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'x.html');
	const bad = await fetch(`${t.url}/api/messages/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${ann.token}` }, body: evil });
	assert.equal(bad.status, 400);
});

test('a socket without a valid token is refused', async () => {
	await assert.rejects(t.socketFor('not-a-token'));
});

test('encryption keys are private and encrypted message text is never persisted in plaintext', async () => {
	const chatResponse = await t.api('POST', '/chats', { token: ann.token, body: { userId: bob.user._id } });
	const encryptionChatId = chatResponse.body.chat._id;
	const bundleFor = (fill) => ({
		version: 1,
		publicKey: Buffer.from(JSON.stringify(crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'jwk' }))).toString('base64url'),
		encryptedPrivateKey: fill.toLowerCase().repeat(120),
		salt: 's'.repeat(22),
		iv: 'i'.repeat(16),
		iterations: 310000,
	});
	const annBundle = bundleFor('A');
	const bobBundle = bundleFor('B');
	assert.equal((await t.api('PUT', '/users/me/encryption', { token: ann.token, body: { encryption: { ...annBundle, publicKey: 'not-a-key' } } })).status, 400);
	assert.equal((await t.api('PUT', '/users/me/encryption', { token: ann.token, body: { encryption: annBundle } })).status, 201);
	assert.equal((await t.api('PUT', '/users/me/encryption', { token: bob.token, body: { encryption: bobBundle } })).status, 201);
	assert.equal((await t.api('PUT', '/users/me/encryption', { token: ann.token, body: { encryption: annBundle } })).status, 409);

	const me = await t.api('GET', '/auth/me', { token: ann.token });
	assert.equal(Object.hasOwn(me.body.user, 'encryption'), false);
	const keys = await t.api('GET', `/chats/${encryptionChatId}/encryption-keys`, { token: ann.token });
	assert.equal(keys.status, 200);
	assert.deepEqual(new Set(keys.body.keys.map((item) => item.userId)), new Set([ann.user._id, bob.user._id]));
	assert.equal((await t.api('GET', `/chats/${encryptionChatId}/encryption-keys`, { token: cat.token })).status, 404);

	const socket = await t.socketFor(ann.token);
	const messageId = '65f000000000000000000070';
	const envelope = (recipientId) => ({ recipientId, iv: 'e'.repeat(16), wrappedKey: 'w'.repeat(64) });
	const encryptedPayload = {
		version: 1,
		senderPublicKey: annBundle.publicKey,
		iv: 'n'.repeat(16),
		ciphertext: 'c'.repeat(23),
		envelopes: [envelope(ann.user._id), envelope(bob.user._id)],
	};
	const receiver = await t.socketFor(bob.token);
	const received = t.waitFor(receiver, 'newMessageReceived');
	const ackPromise = new Promise((resolve) => socket.emit('newMessage', { chatId: encryptionChatId, _id: messageId, encryptedPayload }, resolve));
	const [ack, event] = await Promise.all([ackPromise, received]);
	assert.equal(ack.ok, true, ack.error);
	assert.equal(event.content, '');
	assert.equal(event.encryptedPayload.ciphertext, encryptedPayload.ciphertext);
	const persisted = await Message.findById(messageId).lean();
	assert.equal(persisted.content, '');
	assert.equal(persisted.encryptedPayload.ciphertext, encryptedPayload.ciphertext);
	assert.equal((await t.api('GET', `/messages/${encryptionChatId}`, { token: ann.token })).body.messages.find((item) => item._id === messageId).content, '');

	const wrongKeyAck = await new Promise((resolve) =>
		socket.emit('newMessage', {
			chatId: encryptionChatId,
			_id: '65f000000000000000000071',
			encryptedPayload: { ...encryptedPayload, senderPublicKey: bobBundle.publicKey },
		}, resolve)
	);
	assert.equal(wrongKeyAck.ok, false);
	const resetBundle = bundleFor('C');
	assert.equal((await t.api('POST', '/users/me/encryption/reset', { token: ann.token, body: { encryption: resetBundle } })).status, 200);
	assert.equal((await t.api('GET', '/users/me/encryption', { token: ann.token })).body.encryption.publicKey, resetBundle.publicKey);

	env.requireE2EE = true;
	try {
		const plaintextAck = await new Promise((resolve) =>
			socket.emit('newMessage', { chatId: encryptionChatId, message: 'plaintext must be rejected' }, resolve)
		);
		assert.deepEqual(plaintextAck, { ok: false, error: 'Message text must be encrypted in the browser' });
	} finally {
		env.requireE2EE = false;
	}
});
