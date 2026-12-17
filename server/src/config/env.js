require('dotenv').config();

const env = {
	port: Number(process.env.PORT) || 5050,
	mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vedaz-chat',
	redisUrl: process.env.REDIS_URL || '',
	requireE2EE: process.env.REQUIRE_E2EE !== 'false',
	jwtSecret: process.env.JWT_SECRET || '',
	jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
	clientOrigins: (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map((s) => s.trim()),
	isProd: process.env.NODE_ENV === 'production',
};

if (!env.jwtSecret) {
	if (env.isProd) throw new Error('JWT_SECRET must be set in production');
	env.jwtSecret = 'dev-only-secret-change-me';
	console.warn('[config] JWT_SECRET is not set, using an insecure development default');
}

module.exports = env;
