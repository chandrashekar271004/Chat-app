const LIMITS = Object.freeze({
	message: Object.freeze({ capacity: 30, refillPerSecond: 1 }),
	typing: Object.freeze({ capacity: 6, refillPerSecond: 0.5 }),
});

const SPAM_WINDOW_MS = 5000;
const SPAM_VIOLATION_LIMIT = 5;
const SPAM_COOLDOWN_MS = 10000;

const REDIS_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local blockedFor = redis.call('PTTL', KEYS[3])
if blockedFor > 0 then return {0, blockedFor, 1} end

local capacity = tonumber(ARGV[1])
local refillPerSecond = tonumber(ARGV[2])
local tokens = tonumber(redis.call('HGET', KEYS[1], 'tokens')) or capacity
local updatedAt = tonumber(redis.call('HGET', KEYS[1], 'updatedAt')) or now
tokens = math.min(capacity, tokens + math.max(0, now - updatedAt) * refillPerSecond / 1000)

if tokens < 1 then
	local violations = redis.call('INCR', KEYS[2])
	if violations == 1 then redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[3])) end
	if violations >= tonumber(ARGV[4]) then
		redis.call('PSETEX', KEYS[3], tonumber(ARGV[5]), '1')
		redis.call('DEL', KEYS[2])
		return {0, tonumber(ARGV[5]), 1}
	end
	local retryAfter = math.ceil((1 - tokens) * 1000 / refillPerSecond)
	redis.call('HSET', KEYS[1], 'tokens', tokens, 'updatedAt', now)
	redis.call('PEXPIRE', KEYS[1], 60000)
	return {0, retryAfter, 0}
end

redis.call('HSET', KEYS[1], 'tokens', tokens - 1, 'updatedAt', now)
redis.call('PEXPIRE', KEYS[1], 60000)
redis.call('DEL', KEYS[2])
return {1, 0, 0}
`;

const createSocketRateLimiter = (redisClient) => {
	const buckets = new Map();
	const violations = new Map();
	const blockedUntil = new Map();

	const consumeInMemory = (userId, action, now) => {
		const blocked = blockedUntil.get(userId) || 0;
		if (blocked > now) return { allowed: false, retryAfterMs: blocked - now, spamGuard: true };
		if (blocked) blockedUntil.delete(userId);

		const limits = LIMITS[action];
		const key = `${userId}:${action}`;
		const current = buckets.get(key) || { tokens: limits.capacity, updatedAt: now };
		current.tokens = Math.min(limits.capacity, current.tokens + Math.max(0, now - current.updatedAt) * limits.refillPerSecond / 1000);
		current.updatedAt = now;
		if (current.tokens < 1) {
			buckets.set(key, current);
			const previous = violations.get(userId);
			const spam = !previous || previous.expiresAt <= now ? { count: 0, expiresAt: now + SPAM_WINDOW_MS } : previous;
			spam.count += 1;
			violations.set(userId, spam);
			if (spam.count >= SPAM_VIOLATION_LIMIT) {
				blockedUntil.set(userId, now + SPAM_COOLDOWN_MS);
				violations.delete(userId);
				return { allowed: false, retryAfterMs: SPAM_COOLDOWN_MS, spamGuard: true };
			}
			return {
				allowed: false,
				retryAfterMs: Math.ceil((1 - current.tokens) * 1000 / limits.refillPerSecond),
				spamGuard: false,
			};
		}

		current.tokens -= 1;
		buckets.set(key, current);
		violations.delete(userId);
		return { allowed: true, retryAfterMs: 0, spamGuard: false };
	};

	return {
		consume: async (userId, action) => {
			const limits = LIMITS[action];
			if (!limits) throw new Error(`Unknown socket rate-limit action: ${action}`);
			if (!redisClient) return consumeInMemory(String(userId), action, Date.now());

			try {
				const result = await redisClient.eval(REDIS_SCRIPT, {
					keys: [
						`vedaz:socket-rate:${action}:${userId}`,
						`vedaz:socket-spam:${userId}:violations`,
						`vedaz:socket-spam:${userId}:blocked`,
					],
					arguments: [
						String(limits.capacity),
						String(limits.refillPerSecond),
						String(SPAM_WINDOW_MS),
						String(SPAM_VIOLATION_LIMIT),
						String(SPAM_COOLDOWN_MS),
					],
				});
				return { allowed: Number(result[0]) === 1, retryAfterMs: Number(result[1]), spamGuard: Number(result[2]) === 1 };
			} catch (cause) {
				const error = new Error('Socket rate limiter is unavailable', { cause });
				error.code = 'RATE_LIMITER_UNAVAILABLE';
				throw error;
			}
		},
	};
};

module.exports = { createSocketRateLimiter, LIMITS, SPAM_COOLDOWN_MS, SPAM_VIOLATION_LIMIT };
