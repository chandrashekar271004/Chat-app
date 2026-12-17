const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { webcrypto } = require('node:crypto');
const ts = require('typescript');

global.crypto = webcrypto;

const source = fs.readFileSync(path.join(__dirname, '../src/utils/encryption.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const encryptionModule = { exports: {} };
new Function('require', 'module', 'exports', outputText)(require, encryptionModule, encryptionModule.exports);
const { createEncryptionBundle, decryptMessage, encryptMessage, unlockEncryptionBundle } = encryptionModule.exports;

test('message text encrypts for every participant and decrypts only with the matching private key', async () => {
	const aliceId = '65f000000000000000000001';
	const bobId = '65f000000000000000000002';
	const chatId = '65f000000000000000000003';
	const [alice, bob] = await Promise.all([createEncryptionBundle('alice passphrase long enough'), createEncryptionBundle('bob passphrase long enough')]);
	const messageId = '65f000000000000000000004';
	const plaintext = 'Secret text visible only in the browser';
	const encryptedPayload = await encryptMessage(alice.privateKey, alice.bundle.publicKey, chatId, messageId, plaintext, [
		{ userId: aliceId, publicKey: alice.bundle.publicKey },
		{ userId: bobId, publicKey: bob.bundle.publicKey },
	]);

	assert.equal(Object.hasOwn(encryptedPayload, 'content'), false);
	const base = { _id: messageId, chat: chatId, sender: aliceId, content: '', encryptedPayload, status: 'sent', createdAt: new Date().toISOString() };
	assert.equal((await decryptMessage(alice.privateKey, aliceId, base)).content, plaintext);
	assert.equal((await decryptMessage(bob.privateKey, bobId, base)).content, plaintext);
	const stranger = await createEncryptionBundle('stranger passphrase long enough');
	assert.match((await decryptMessage(stranger.privateKey, '65f000000000000000000005', base)).decryptionError, /not encrypted for this account/);
});

test('private keys are passphrase protected and corrupted ciphertext reports decryption failure', async () => {
	const account = await createEncryptionBundle('correct horse battery staple');
	const unlocked = await unlockEncryptionBundle(account.bundle, 'correct horse battery staple');
	await assert.rejects(unlockEncryptionBundle(account.bundle, 'incorrect passphrase'));

	const chatId = '65f000000000000000000013';
	const messageId = '65f000000000000000000014';
	const payload = await encryptMessage(account.privateKey, account.bundle.publicKey, chatId, messageId, 'Tamper test', [
		{ userId: '65f000000000000000000011', publicKey: account.bundle.publicKey },
	]);
	const corrupted = { version: 1, senderPublicKey: payload.senderPublicKey, iv: payload.iv, ciphertext: `${payload.ciphertext.slice(0, -1)}A`, envelopes: payload.envelopes };
	const result = await decryptMessage(unlocked, '65f000000000000000000011', {
		_id: messageId,
		chat: chatId,
		sender: '65f000000000000000000011',
		content: '',
		encryptedPayload: corrupted,
		status: 'sent',
		createdAt: new Date().toISOString(),
	});
	assert.match(result.decryptionError, /cannot be decrypted/);
});
