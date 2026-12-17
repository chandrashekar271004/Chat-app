import { LoaderCircle, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '~/lib/api';
import type { Message } from '~/types';
import { formatClock } from '~/utils/format';
import { useEncryption } from '~/context/EncryptionContext';

const PAGE_SIZE = 20;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const highlightMatches = (text: string, query: string) => {
	const terms = query.trim().split(/\s+/).filter(Boolean);
	if (!terms.length) return text;
	const regex = new RegExp(`(${terms.map(escapeRegex).join('|')})`, 'ig');
	return text.split(regex).map((part, index) =>
		terms.some((term) => part.toLocaleLowerCase() === term.toLocaleLowerCase()) ? (
			<mark key={index} className='rounded bg-yellow-200 px-0.5 text-inherit'>
				{part}
			</mark>
		) : (
			part
		)
	);
};

export const ChatSearchPanel = ({ chatId, onSelect, onClose }: { chatId: string; onSelect: (message: Message) => void; onClose: () => void }) => {
	const { decrypt } = useEncryption();
	const [query, setQuery] = useState('');
	const [results, setResults] = useState<Message[]>([]);
	const [hasMore, setHasMore] = useState(false);
	const [loading, setLoading] = useState(false);
	const [loadingMore, setLoadingMore] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const queryRef = useRef(query);
	queryRef.current = query;

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	useEffect(() => {
		const normalized = query.trim();
		let active = true;
		setResults([]);
		setHasMore(false);
		setError(null);
		if (!normalized) {
			setLoading(false);
			return () => {
				active = false;
			};
		}

		setLoading(true);
		const timer = setTimeout(async () => {
			try {
				const { data } = await api.get(`/messages/${chatId}/search`, { params: { q: normalized, limit: PAGE_SIZE } });
				if (active) {
					setResults(await Promise.all((data.messages as Message[]).map(decrypt)));
					setHasMore(Boolean(data.hasMore));
				}
			} catch (err) {
				if (active) setError(errorMessage(err, 'Could not search messages'));
			} finally {
				if (active) setLoading(false);
			}
		}, 250);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [chatId, decrypt, query]);

	const loadMore = async () => {
		const normalized = query.trim();
		const cursor = results[results.length - 1]?._id;
		if (!cursor || !normalized || !hasMore || loadingMore) return;
		setLoadingMore(true);
		setError(null);
		try {
			const { data } = await api.get(`/messages/${chatId}/search`, { params: { q: normalized, limit: PAGE_SIZE, before: cursor } });
			if (queryRef.current.trim() !== normalized) return;
			const next = await Promise.all((data.messages as Message[]).map(decrypt));
			setResults((previous) => {
				const seen = new Set(previous.map((message) => message._id));
				return [...previous, ...next.filter((message) => !seen.has(message._id))];
			});
			setHasMore(Boolean(data.hasMore));
		} catch (err) {
			if (queryRef.current.trim() === normalized) setError(errorMessage(err, 'Could not load more search results'));
		} finally {
			setLoadingMore(false);
		}
	};

	return (
		<div className='absolute left-4 right-4 top-full z-40 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl md:left-auto md:w-[28rem]' role='search'>
			<div className='flex items-center gap-2 border-b px-3 py-2'>
				<Search className='h-4 w-4 shrink-0 text-gray-500' aria-hidden />
				<input
					ref={inputRef}
					type='search'
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={(event) => event.key === 'Escape' && onClose()}
					placeholder='Search messages'
					aria-label='Search messages in this chat'
					className='min-w-0 flex-1 bg-transparent py-1 text-sm outline-none'
				/>
				<button type='button' onClick={onClose} aria-label='Close message search' className='rounded p-1 text-gray-500 hover:bg-gray-100'>
					<X className='h-4 w-4' />
				</button>
			</div>
			<div className='max-h-80 overflow-y-auto' aria-live='polite'>
				<p className='border-b bg-amber-50 px-4 py-2 text-xs text-amber-900'>
					End-to-end encrypted messages are not indexed by the server, so search only finds legacy plain-text messages.
				</p>
				{loading && (
					<div className='flex items-center justify-center gap-2 px-4 py-6 text-sm text-gray-500'>
						<LoaderCircle className='h-4 w-4 animate-spin' />
						Searching…
					</div>
				)}
				{error && <p className='px-4 py-3 text-sm text-red-600'>{error}</p>}
				{!loading && !error && query.trim() && results.length === 0 && <p className='px-4 py-5 text-center text-sm text-gray-500'>No messages found</p>}
				{results.map((message) => (
					<button
						key={message._id}
						type='button'
						onClick={() => onSelect(message)}
						className='block w-full border-b px-4 py-3 text-left last:border-0 hover:bg-purple-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-purple-500'
					>
						<span className='mb-1 block text-[11px] text-gray-500'>{formatClock(message.createdAt)}</span>
						<span className='block line-clamp-2 text-sm text-gray-800'>{message.decryptionError || highlightMatches(message.content, query)}</span>
					</button>
				))}
				{hasMore && !loading && (
					<button type='button' disabled={loadingMore} onClick={() => void loadMore()} className='flex w-full items-center justify-center gap-2 px-4 py-3 text-sm font-medium text-purple-800 hover:bg-purple-50 disabled:opacity-60'>
						{loadingMore && <LoaderCircle className='h-4 w-4 animate-spin' />}
						Load more results
					</button>
				)}
			</div>
		</div>
	);
};
