process.env.REQUIRE_E2EE = 'false';
process.env.REDIS_URL = '';

const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: connect } = require('socket.io-client');
const createApp = require('../src/app');
const setupSocket = require('../src/socket');

// Boots the whole server on a throw-away in-memory MongoDB and a random port
const startTestServer = async () => {
	const mongod = await MongoMemoryServer.create();
	await mongoose.connect(mongod.getUri());
	const server = http.createServer(createApp());
	const socketRuntime = await setupSocket(server);
	await new Promise((r) => server.listen(0, r));
	const url = `http://localhost:${server.address().port}`;

	const api = async (method, path, { token, body } = {}) => {
		const res = await fetch(`${url}/api${path}`, {
			method,
			headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		return { status: res.status, body: await res.json() };
	};

	const register = async (name) => {
		const { body } = await api('POST', '/auth/register', { body: { name, email: `${name.toLowerCase()}@test.dev`, password: 'password123' } });
		return { token: body.token, user: body.user };
	};

	const sockets = [];
	const socketFor = (token) =>
		new Promise((resolve, reject) => {
			const s = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false });
			sockets.push(s);
			s.on('connect', () => resolve(s));
			s.on('connect_error', reject);
		});
	const waitFor = (socket, event, ms = 3000) =>
		new Promise((resolve, reject) => {
			const t = setTimeout(() => reject(new Error(`timed out waiting for "${event}"`)), ms);
			socket.once(event, (data) => {
				clearTimeout(t);
				resolve(data);
			});
		});

	const stop = async () => {
		sockets.forEach((s) => s.close());
		await socketRuntime.close();
		await new Promise((r) => setTimeout(r, 100));
		await mongoose.disconnect();
		await mongod.stop();
	};

	return { url, api, register, socketFor, waitFor, stop };
};

module.exports = { startTestServer };
