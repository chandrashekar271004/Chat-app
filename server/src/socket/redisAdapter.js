const { createAdapter } = require('@socket.io/redis-adapter');
const { createClient } = require('redis');
const env = require('../config/env');
const { createSocketRateLimiter } = require('./rateLimiter');

const configureRedisAdapter = async (io) => {
	if (!env.redisUrl) return { rateLimiter: createSocketRateLimiter(), close: async () => {} };

	const pubClient = createClient({ url: env.redisUrl });
	const subClient = pubClient.duplicate();
	const clients = [pubClient, subClient];
	clients.forEach((client) => client.on('error', (error) => console.error('[redis] client error:', error.message)));

	try {
		await Promise.all(clients.map((client) => client.connect()));
		io.adapter(createAdapter(pubClient, subClient));
	} catch (error) {
		for (const client of clients) {
			try {
				if (client.isOpen) await client.quit();
			} catch (closeError) {
				console.error('[redis] client cleanup failed:', closeError.message);
			}
		}
		throw error;
	}

	let closed = false;
	return {
		rateLimiter: createSocketRateLimiter(pubClient),
		close: async () => {
		if (closed) return;
		closed = true;
		await Promise.all(clients.map((client) => (client.isOpen ? client.quit() : undefined)));
		},
	};
};

module.exports = configureRedisAdapter;
