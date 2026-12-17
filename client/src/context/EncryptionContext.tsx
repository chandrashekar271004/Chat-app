import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage } from '~/lib/api';
import type { EncryptedPayload, Message } from '~/types';
import { createEncryptionBundle, decryptMessage as decryptEncryptedMessage, encryptMessage, unlockEncryptionBundle, type StoredEncryptionBundle } from '~/utils/encryption';
import { useAuth } from './AuthContext';

interface EncryptionValue {
	encrypt: (chatId: string, messageId: string, text: string, participantIds: string[]) => Promise<EncryptedPayload>;
	decrypt: (message: Message) => Promise<Message>;
	warmChat: (chatId: string) => Promise<void>;
}

const EncryptionContext = createContext<EncryptionValue | null>(null);

type ViewState = 'loading' | 'setup' | 'locked' | 'ready' | 'error';

export const EncryptionProvider = ({ children }: { children: ReactNode }) => {
	const { user } = useAuth();
	const [state, setState] = useState<ViewState>('loading');
	const [bundle, setBundle] = useState<StoredEncryptionBundle | null>(null);
	const [privateKey, setPrivateKey] = useState<CryptoKey | null>(null);
	const [passphrase, setPassphrase] = useState('');
	const [confirmation, setConfirmation] = useState('');
	const [resetMode, setResetMode] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const chatKeys = useRef(new Map<string, Map<string, string>>());

	useEffect(() => {
		let cancelled = false;
		setState('loading');
		setPrivateKey(null);
		setBundle(null);
		chatKeys.current.clear();
		api
			.get<{ encryption: StoredEncryptionBundle | null }>('/users/me/encryption')
			.then(({ data }) => {
				if (cancelled) return;
				setBundle(data.encryption);
				setState(data.encryption ? 'locked' : 'setup');
			})
			.catch((err) => {
				if (cancelled) return;
				setError(errorMessage(err, 'Could not load encryption settings.'));
				setState('error');
			});
		return () => {
			cancelled = true;
		};
	}, [user?._id]);

	const provision = useCallback(async (reset: boolean) => {
		setError('');
		if (passphrase.length < 12) {
			setError('Use an encryption passphrase with at least 12 characters.');
			return;
		}
		if (passphrase !== confirmation) {
			setError('The passphrases do not match.');
			return;
		}
		setBusy(true);
		try {
			const created = await createEncryptionBundle(passphrase);
			if (reset) await api.post('/users/me/encryption/reset', { encryption: created.bundle });
			else await api.put('/users/me/encryption', { encryption: created.bundle });
			setBundle(created.bundle);
			setPrivateKey(created.privateKey);
			setPassphrase('');
			setConfirmation('');
			setResetMode(false);
			setState('ready');
		} catch (err) {
			setError(errorMessage(err, 'Could not create encryption keys.'));
		} finally {
			setBusy(false);
		}
	}, [confirmation, passphrase]);

	const unlock = useCallback(async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!bundle) return;
		setError('');
		setBusy(true);
		try {
			const key = await unlockEncryptionBundle(bundle, passphrase);
			setPrivateKey(key);
			setPassphrase('');
			setState('ready');
		} catch {
			setError('That passphrase could not unlock your encryption key. If you have lost it, you can reset the key, but old encrypted messages will no longer be readable.');
		} finally {
			setBusy(false);
		}
	}, [bundle, passphrase]);

	const getChatKeys = useCallback(async (chatId: string) => {
		const cached = chatKeys.current.get(chatId);
		try {
			const { data } = await api.get<{ keys: Array<{ userId: string; publicKey: string }>; missingUserIds: string[] }>(
				`/chats/${chatId}/encryption-keys`
			);
			if (data.missingUserIds.length) {
				throw new Error('Every chat member must set up encryption before encrypted messages can be sent.');
			}
			const keys = new Map(data.keys.map((item) => [item.userId, item.publicKey]));
			chatKeys.current.set(chatId, keys);
			return keys;
		} catch (error) {
			if (cached && !navigator.onLine) return cached;
			throw error;
		}
	}, []);

	const encrypt = useCallback(async (chatId: string, messageId: string, text: string, participantIds: string[]) => {
		if (!privateKey || !bundle || !user) throw new Error('Unlock encryption before sending messages.');
		const keys = await getChatKeys(chatId);
		const recipients = participantIds.map((userId) => {
			const publicKey = keys.get(userId);
			if (!publicKey) throw new Error('A chat member’s encryption key is unavailable. Refresh the chat and try again.');
			return { userId, publicKey };
		});
		return encryptMessage(privateKey, bundle.publicKey, chatId, messageId, text, recipients);
	}, [bundle, getChatKeys, privateKey, user]);

	const warmChat = useCallback(async (chatId: string) => {
		await getChatKeys(chatId);
	}, [getChatKeys]);

	const decrypt = useCallback(async (message: Message) => {
		if (!privateKey || !user) return message;
		return decryptEncryptedMessage(privateKey, user._id, message);
	}, [privateKey, user]);

	const value = useMemo(() => ({ encrypt, decrypt, warmChat }), [decrypt, encrypt, warmChat]);

	if (state === 'loading') {
		return <div className='flex h-[100dvh] items-center justify-center text-sm text-gray-500'>Loading encryption settings…</div>;
	}

	if (state !== 'ready') {
		const setupMode = state === 'setup' || resetMode;
		const submit = (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault();
			void provision(state === 'locked' || resetMode);
		};
		return (
			<main className='flex min-h-[100dvh] items-center justify-center bg-[#F7F3FA] p-5'>
				<section className='w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-lg'>
					<h1 className='text-xl font-semibold text-[#641368]'>Secure your messages</h1>
					<p className='text-sm leading-6 text-gray-600'>
						{setupMode
							? 'Create a separate encryption passphrase. It encrypts your private key before it is stored, and is never sent to the server.'
							: 'Enter your encryption passphrase to unlock your messages on this device.'}
					</p>
					{setupMode && (
						<p className='rounded-lg bg-amber-50 p-3 text-sm text-amber-900'>
							Keep this passphrase safe. If you lose it, old encrypted messages cannot be recovered. Resetting creates a new key and does not restore old messages.
						</p>
					)}
					{state === 'error' && <p role='alert' className='text-sm text-red-600'>{error}</p>}
					{state !== 'error' && (
						<form onSubmit={setupMode ? submit : unlock} className='space-y-3'>
							<label className='block space-y-1 text-sm font-medium text-gray-700'>
								Encryption passphrase
								<input
									type='password'
									autoComplete='current-password'
									minLength={setupMode ? 12 : undefined}
									required
									value={passphrase}
									onChange={(event) => setPassphrase(event.target.value)}
									className='w-full rounded-lg border border-gray-300 px-3 py-2 font-normal outline-none focus:border-purple-500'
								/>
							</label>
							{setupMode && (
								<label className='block space-y-1 text-sm font-medium text-gray-700'>
									Confirm passphrase
									<input
										type='password'
										autoComplete='new-password'
										minLength={12}
										required
										value={confirmation}
										onChange={(event) => setConfirmation(event.target.value)}
										className='w-full rounded-lg border border-gray-300 px-3 py-2 font-normal outline-none focus:border-purple-500'
									/>
								</label>
							)}
							{error && <p role='alert' className='text-sm text-red-600'>{error}</p>}
							<button disabled={busy} className='w-full rounded-lg bg-[#641368] px-4 py-2.5 font-medium text-white disabled:opacity-60'>
								{busy ? 'Please wait…' : setupMode ? (resetMode ? 'Reset encryption key' : 'Create encryption key') : 'Unlock messages'}
							</button>
						</form>
					)}
					{state === 'locked' && !resetMode && (
						<button
							type='button'
							onClick={() => {
								setError('');
								setPassphrase('');
								setConfirmation('');
								setResetMode(true);
							}}
							className='w-full text-sm text-red-700 underline'
						>
							I lost my passphrase — reset encryption
						</button>
					)}
					{resetMode && (
						<button type='button' onClick={() => setResetMode(false)} className='w-full text-sm text-gray-600 underline'>
							Cancel key reset
						</button>
					)}
					{state === 'error' && (
						<button type='button' onClick={() => window.location.reload()} className='w-full text-sm text-[#641368] underline'>
							Retry
						</button>
					)}
				</section>
			</main>
		);
	}

	return <EncryptionContext.Provider value={value}>{children}</EncryptionContext.Provider>;
};

export const useEncryption = () => {
	const context = useContext(EncryptionContext);
	if (!context) throw new Error('useEncryption must be used inside <EncryptionProvider>');
	return context;
};
