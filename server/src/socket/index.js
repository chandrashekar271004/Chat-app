const { Server } = require('socket.io');
const User = require('../models/user.model');
const Chat = require('../models/chat.model');
const env = require('../config/env');
const { verifyToken } = require('../utils/token');
const { findChatFor, otherParticipants } = require('../utils/chatAccess');
const HttpError = require('../utils/httpError');
const { setIO, userRoom, emitToUser, isOnline } = require('./realtime');
const { createMessage, advanceStatus } = require('../services/messageService');
const configureRedisAdapter = require('./redisAdapter');

const MAX_LENGTH = 4000;

const partnerIdsOf = async (userId) => {
	const chats = await Chat.find({ participants: userId }, { participants: 1 }).lean();
	return [...new Set(chats.flatMap((chat) => otherParticipants(chat, userId).map(String)))];
};

/**
 * Socket events (client -> server)
 *   newMessage { chatId, message, _id, replyTo? }  send a text message; `_id` is made up by the sender's app
 *   message_delivered { chatId, messageIds }  my app has these messages
 *   messages_read { chatId, messageIds }      I'm looking at these messages
 *   typing { chatId } / stopTyping { chatId }
 * Socket events (server -> client)
 *   messageSent, newMessageReceived           a message (to the sender's apps / the receiver's apps)
 *   messages_status { chatId, messageIds, status }   ticks changed (to the sender's apps)
 *   typing / stopTyping { chatId, senderId }
 *   isOnline { userId, online }, onlineUsers [ids]
 */
const setupSocket = async (httpServer) => {
	const io = new Server(httpServer, {
		cors: { origin: env.clientOrigins, credentials: true },
		// A frozen app is dropped after at most ~25 s, so events stop going to dead sockets
		pingInterval: 15000,
		pingTimeout: 10000,
	});
	const { rateLimiter, close: closeRedis } = await configureRedisAdapter(io);
	setIO(io);

	io.use((socket, next) => {
		try {
			const payload = verifyToken(socket.handshake.auth?.token);
			socket.data.userId = String(payload.sub);
			next();
		} catch {
			next(new Error('unauthorized'));
		}
	});

	io.on('connection', (socket) => {
		const me = socket.data.userId;
		socket.join(userRoom(me));

		socket.on('newMessage', async (payload = {}, ack) => {
			const reply = typeof ack === 'function' ? ack : () => {};
			try {
				const limit = await rateLimiter.consume(me, 'message');
				if (!limit.allowed) {
					return reply({
						ok: false,
						code: limit.spamGuard ? 'SPAM_GUARD' : 'RATE_LIMITED',
						error: limit.spamGuard ? 'Too many rapid requests; sending is temporarily paused' : 'Message rate limit exceeded',
						retryAfterMs: limit.retryAfterMs,
					});
				}
				const encryptedPayload = payload.encryptedPayload;
				const content = encryptedPayload ? '' : String(payload.message ?? '').trim();
				if (env.requireE2EE && !encryptedPayload) return reply({ ok: false, error: 'Message text must be encrypted in the browser' });
				if (!content && !encryptedPayload) return reply({ ok: false, error: 'Message is empty' });
				if (content.length > MAX_LENGTH) return reply({ ok: false, error: `Message is too long (max ${MAX_LENGTH} characters)` });
				const chat = await findChatFor(payload.chatId, me);
				if (!chat) return reply({ ok: false, error: 'Chat not found' });
				// The receiver comes from the chat, never from the client
				await createMessage({ chat, senderId: me, id: payload._id, content, encryptedPayload, replyTo: payload.replyTo });
				reply({ ok: true });
			} catch (err) {
				if (err instanceof HttpError) return reply({ ok: false, error: err.message });
				if (err.code === 'RATE_LIMITER_UNAVAILABLE') {
					return reply({ ok: false, code: err.code, error: 'Message service temporarily unavailable; try again shortly' });
				}
				console.error('[socket] newMessage failed:', err.message);
				reply({ ok: false, error: 'Could not send the message' });
			}
		});

		const statusHandler = (status) => async (payload = {}) => {
			try {
				const chat = await findChatFor(payload.chatId, me);
				if (!chat || !Array.isArray(payload.messageIds) || !payload.messageIds.length) return;
				await advanceStatus({ chatId: chat._id, receiverId: me, messageIds: payload.messageIds.slice(0, 500), status });
			} catch (err) {
				console.error(`[socket] ${status} failed:`, err.message);
			}
		};
		socket.on('message_delivered', statusHandler('delivered'));
		socket.on('messages_read', statusHandler('read'));

		const typingHandler = (event) => async ({ chatId } = {}, ack) => {
			const reply = typeof ack === 'function' ? ack : () => {};
			try {
				const limit = await rateLimiter.consume(me, 'typing');
				if (!limit.allowed) {
					return reply({
						ok: false,
						code: limit.spamGuard ? 'SPAM_GUARD' : 'RATE_LIMITED',
						error: limit.spamGuard ? 'Typing events are temporarily paused' : 'Typing rate limit exceeded',
						retryAfterMs: limit.retryAfterMs,
					});
				}
				const chat = await findChatFor(chatId, me);
				if (!chat) return reply({ ok: false, code: 'CHAT_NOT_FOUND', error: 'Chat not found' });
				otherParticipants(chat, me).forEach((recipientId) => emitToUser(recipientId, event, { chatId: String(chat._id), senderId: me }));
				reply({ ok: true });
			} catch (err) {
				if (err.code === 'RATE_LIMITER_UNAVAILABLE') {
					return reply({ ok: false, code: err.code, error: 'Typing service temporarily unavailable; try again shortly' });
				}
				console.error(`[socket] ${event} failed:`, err.message);
				reply({ ok: false, code: 'SOCKET_EVENT_FAILED', error: 'Could not update typing status' });
			}
		};
		socket.on('typing', typingHandler('typing'));
		socket.on('stopTyping', typingHandler('stopTyping'));

		socket.on('disconnect', async () => {
			try {
				if (await isOnline(me)) return; // another app of this person is still open
				const lastSeenAt = new Date();
				await User.updateOne({ _id: me }, { $set: { lastSeenAt } });
				(await partnerIdsOf(me)).forEach((p) => emitToUser(p, 'isOnline', { userId: me, online: false, lastSeenAt: lastSeenAt.toISOString() }));
			} catch (err) {
				console.error('[socket] disconnect cleanup failed:', err.message);
			}
		});

		// Handlers above are registered before anything is awaited, so an event sent right after connecting is never lost
		(async () => {
			try {
				const connectedSockets = await io.in(userRoom(me)).fetchSockets();
				const firstApp = connectedSockets.length === 1;
				const partners = await partnerIdsOf(me);
				// first open app of this person: tell the people they chat with
				if (firstApp) partners.forEach((p) => emitToUser(p, 'isOnline', { userId: me, online: true }));
				const onlinePartners = await Promise.all(partners.map(async (partner) => ((await isOnline(partner)) ? partner : null)));
				socket.emit('onlineUsers', onlinePartners.filter(Boolean));

				// Messages that arrived while I was offline are now delivered
				const chats = await Chat.find({ participants: me }, { _id: 1 }).lean();
				for (const chat of chats) await advanceStatus({ chatId: chat._id, receiverId: me, status: 'delivered' });
			} catch (err) {
				console.error('[socket] connect setup failed:', err.message);
			}
		})();
	});

	return {
		io,
		close: async () => {
			await new Promise((resolve) => io.close(resolve));
			await closeRedis();
		},
	};
};

module.exports = setupSocket;
