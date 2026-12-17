import { useEffect, useId, useRef, useState } from 'react';
import { MdEmojiEmotions } from 'react-icons/md';
import { composerIconClass } from '~/components/chat-composer';

const categories = [
	{ name: 'Smileys', emojis: ['😀', '😃', '😄', '😁', '😆', '😊', '🙂', '😉', '😍', '🥰', '😘', '😋', '😎', '🤔', '😢', '😭', '😡', '😂', '🤣', '🥳'] },
	{ name: 'Gestures', emojis: ['👋', '👌', '✌️', '🤞', '👍', '👎', '👏', '🙌', '🙏', '💪', '🤝', '🫶'] },
	{ name: 'Hearts', emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '💕', '💖', '💘'] },
	{ name: 'Nature', emojis: ['🐶', '🐱', '🐼', '🦊', '🐻', '🐸', '🌸', '🌻', '🌈', '☀️', '⭐', '🔥'] },
	{ name: 'Food', emojis: ['🍎', '🍕', '🍔', '🍟', '🌮', '🍰', '🍩', '☕', '🍵', '🍺', '🎂', '🍿'] },
];

interface EmojiPickerProps {
	disabled?: boolean;
	onSelect: (emoji: string) => void;
}

export const EmojiPicker = ({ disabled, onSelect }: EmojiPickerProps) => {
	const [open, setOpen] = useState(false);
	const [activeCategory, setActiveCategory] = useState(0);
	const pickerId = useId();
	const pickerRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			if (event.target instanceof Node && !pickerRef.current?.contains(event.target)) setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return;
			setOpen(false);
			triggerRef.current?.focus();
		};
		document.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('keydown', onKeyDown);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKeyDown);
		};
	}, [open]);

	return (
		<div className='relative' ref={pickerRef}>
			<button
				ref={triggerRef}
				type='button'
				disabled={disabled}
				aria-label='Insert emoji'
				aria-expanded={open}
				aria-controls={open ? pickerId : undefined}
				title='Insert emoji'
				onMouseDown={(event) => event.preventDefault()}
				onClick={() => setOpen((value) => !value)}
				className={composerIconClass}
			>
				<MdEmojiEmotions />
			</button>
			{open && (
				<div
					id={pickerId}
					role='dialog'
					aria-label='Emoji picker'
					className='absolute bottom-full left-0 z-30 mb-2 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-gray-200 bg-white p-3 shadow-xl'
				>
					<div role='group' aria-label='Emoji categories' className='mb-2 flex gap-1 overflow-x-auto'>
						{categories.map((category, index) => (
							<button
								key={category.name}
								type='button'
								aria-pressed={activeCategory === index}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => setActiveCategory(index)}
								className={`shrink-0 rounded-lg px-2 py-1 text-xs ${activeCategory === index ? 'bg-purple-100 font-semibold text-purple-800' : 'text-gray-600 hover:bg-gray-100'}`}
							>
								{category.name}
							</button>
						))}
					</div>
					<div className='grid max-h-48 grid-cols-6 gap-1 overflow-y-auto' aria-label={`${categories[activeCategory].name} emojis`}>
						{categories[activeCategory].emojis.map((emoji, index) => (
							<button
								key={`${emoji}-${index}`}
								type='button'
								aria-label={`Insert ${emoji} emoji`}
								title={emoji}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => onSelect(emoji)}
								className='flex h-9 w-9 items-center justify-center rounded-lg text-xl hover:bg-purple-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500'
							>
								{emoji}
							</button>
						))}
					</div>
				</div>
			)}
		</div>
	);
};
