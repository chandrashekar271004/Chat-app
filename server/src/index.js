const http = require('http');
const mongoose = require('mongoose');
const env = require('./config/env');
const connectDB = require('./config/db');
const createApp = require('./app');
const setupSocket = require('./socket');

const start = async () => {
	await connectDB();
	const server = http.createServer(createApp());
	const socketRuntime = await setupSocket(server);
	server.listen(env.port, () => console.log(`[server] listening on http://localhost:${env.port}`));
	const shutdown = async () => {
		try {
			await socketRuntime.close();
			await mongoose.disconnect();
		} catch (error) {
			console.error('[server] shutdown failed:', error.message);
			process.exitCode = 1;
		}
	};
	process.once('SIGINT', shutdown);
	process.once('SIGTERM', shutdown);
};

start().catch((err) => {
	console.error('[server] failed to start:', err.message);
	process.exit(1);
});
