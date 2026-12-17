/* eslint-disable jsx-a11y/media-has-caption */
import { useEffect, useRef, useState } from 'react';
import { FileText, Download, MoreVertical, Pause, Play } from 'lucide-react';
import { toast } from 'sonner';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '~/components/ui/dropdown-menu';

interface RenderAttachmentProps {
	file: 'video' | 'image' | 'audio' | 'document' | 'file' | string;
	url: string;
	/** original file name, when the server kept it */
	name?: string;
}

/**
 * Chrome's MediaRecorder writes WebM without a duration, so a voice note shows 0:00 until it has played through.
 * Seeking far past the end once makes the browser work the real duration out; then go back to the start.
 */
const SPEEDS = [1, 1.5, 2];

const formatTime = (seconds: number) => {
	if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
	const whole = Math.floor(seconds);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

const AudioPlayer = ({ url }: { url: string }) => {
	const ref = useRef<HTMLAudioElement>(null);
	const fixingRef = useRef(false);
	const restoredRef = useRef(false);
	const storageNoticeShownRef = useRef(false);
	const [playing, setPlaying] = useState(false);
	const [current, setCurrent] = useState(0);
	const [duration, setDuration] = useState(0);
	const [speed, setSpeed] = useState(1);
	const [waveform, setWaveform] = useState<number[]>([]);
	const [waveformUnavailable, setWaveformUnavailable] = useState(false);
	const storageKey = `vedaz:audio-playback:${url}`;

	const reportStorageError = (error: unknown) => {
		console.error('Could not access saved voice-message playback position', error);
		if (!storageNoticeShownRef.current) {
			storageNoticeShownRef.current = true;
			toast.error('Playback position could not be saved on this browser.');
		}
	};

	const savePosition = (position: number) => {
		try {
			window.localStorage.setItem(storageKey, String(position));
		} catch (error) {
			reportStorageError(error);
		}
	};

	useEffect(() => {
		const audio = ref.current;
		if (!audio) return;
		fixingRef.current = false;
		restoredRef.current = false;
		storageNoticeShownRef.current = false;
		setPlaying(false);
		setCurrent(0);
		setDuration(0);
		setSpeed(1);
		audio.playbackRate = 1;
		const restorePosition = () => {
			if (restoredRef.current) return;
			restoredRef.current = true;
			try {
				const saved = window.localStorage.getItem(storageKey);
				const position = saved === null ? 0 : Number(saved);
				if (Number.isFinite(position) && position > 0 && position < audio.duration) {
					audio.currentTime = position;
					setCurrent(position);
				} else if (saved !== null) {
					window.localStorage.removeItem(storageKey);
				}
			} catch (error) {
				reportStorageError(error);
			}
		};
		const readDuration = () => {
			if (Number.isFinite(audio.duration)) {
				setDuration(audio.duration);
				if (fixingRef.current) {
					fixingRef.current = false;
					audio.currentTime = 0;
					setCurrent(0);
				}
				restorePosition();
			}
		};
		const onMeta = () => {
			if (audio.duration === Infinity || Number.isNaN(audio.duration)) {
				fixingRef.current = true;
				audio.currentTime = 1e101;
			} else {
				readDuration();
			}
		};
		const onTime = () => {
			readDuration();
			if (!fixingRef.current) {
				setCurrent(audio.currentTime);
				savePosition(audio.currentTime);
			}
		};
		const onPlay = () => setPlaying(true);
		const onPause = () => {
			setPlaying(false);
			if (!fixingRef.current) savePosition(audio.currentTime);
		};
		const onEnded = () => {
			setPlaying(false);
			audio.currentTime = 0;
			setCurrent(0);
			savePosition(0);
		};
		audio.addEventListener('loadedmetadata', onMeta);
		audio.addEventListener('durationchange', readDuration);
		audio.addEventListener('timeupdate', onTime);
		audio.addEventListener('play', onPlay);
		audio.addEventListener('pause', onPause);
		audio.addEventListener('ended', onEnded);
		return () => {
			audio.removeEventListener('loadedmetadata', onMeta);
			audio.removeEventListener('durationchange', readDuration);
			audio.removeEventListener('timeupdate', onTime);
			audio.removeEventListener('play', onPlay);
			audio.removeEventListener('pause', onPause);
			audio.removeEventListener('ended', onEnded);
		};
	}, [storageKey, url]);

	useEffect(() => {
		const controller = new AbortController();
		let cancelled = false;
		let context: AudioContext | null = null;
		let closeRequested = false;
		const closeContext = () => {
			if (!context || context.state === 'closed' || closeRequested) return;
			closeRequested = true;
			void context.close().catch((error) => console.error('Could not close audio context after waveform decoding', error));
		};
		const loadWaveform = async () => {
			try {
				const response = await fetch(url, { signal: controller.signal });
				if (!response.ok) throw new Error(`Audio request failed with status ${response.status}`);
				const audioContext = new AudioContext();
				context = audioContext;
				const buffer = await audioContext.decodeAudioData(await response.arrayBuffer());
				if (cancelled) return;
				const samples = buffer.getChannelData(0);
				const barCount = 44;
				const samplesPerBar = Math.max(1, Math.ceil(samples.length / barCount));
				const levels = Array.from({ length: barCount }, (_, bar) => {
					const start = bar * samplesPerBar;
					const end = Math.min(samples.length, start + samplesPerBar);
					let peak = 0;
					for (let index = start; index < end; index++) peak = Math.max(peak, Math.abs(samples[index]));
					return Math.max(0.08, peak);
				});
				setWaveform(levels);
			} catch (error) {
				if (cancelled) return;
				console.error('Could not decode the voice-message waveform', error);
				setWaveformUnavailable(true);
			} finally {
				closeContext();
			}
		};
		setWaveform([]);
		setWaveformUnavailable(false);
		void loadWaveform();
		return () => {
			cancelled = true;
			controller.abort();
			closeContext();
		};
	}, [url]);

	const toggle = () => {
		const audio = ref.current;
		if (!audio) return;
		if (audio.paused) audio.play().catch((error) => {
			setPlaying(false);
			console.error('Could not play voice message', error);
			toast.error('Could not play this voice message.');
		});
		else audio.pause();
	};

	const seek = (value: number) => {
		const audio = ref.current;
		if (!audio || !duration) return;
		audio.currentTime = value;
		setCurrent(value);
		savePosition(value);
	};

	const changeSpeed = (value: number) => {
		setSpeed(value);
		if (ref.current) ref.current.playbackRate = value;
	};

	return (
		<div className='flex w-[260px] max-w-full items-center gap-2 rounded-full bg-white/80 px-2 py-1.5'>
			<audio
				ref={ref}
				src={url}
				preload='metadata'
				className='hidden'
			/>
			<button
				type='button'
				onClick={toggle}
				aria-label={playing ? 'Pause' : 'Play'}
				className='flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[#641368] text-white hover:bg-[#4f0f52]'
			>
				{playing ? <Pause size={14} /> : <Play size={14} className='ml-0.5' />}
			</button>
			<div className='min-w-0 flex-1'>
				<div className='flex h-6 items-center gap-[2px]' aria-hidden='true'>
					{waveform.map((level, index) => (
						<span
							key={index}
							className={`min-w-[2px] flex-1 rounded-full ${duration > 0 && (index + 0.5) / waveform.length <= current / duration ? 'bg-[#641368]' : 'bg-purple-200'}`}
							style={{ height: `${Math.max(3, level * 22)}px` }}
						/>
					))}
				</div>
				<input
					type='range'
					min={0}
					max={duration || 0}
					step={0.1}
					value={Math.min(current, duration || 0)}
					onChange={(e) => seek(Number(e.target.value))}
					aria-label='Seek voice message'
					className='h-1 w-full cursor-pointer accent-[#641368]'
				/>
				{waveformUnavailable && <span className='sr-only' role='status'>Waveform unavailable</span>}
			</div>
			<span className='flex-shrink-0 text-[11px] tabular-nums text-gray-600'>
				{formatTime(playing || current > 0 ? current : duration)}
			</span>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button
						type='button'
						aria-label='More options'
						className='flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100'
					>
						<MoreVertical size={16} />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent
					align='end'
					className='w-44'
				>
					<DropdownMenuItem asChild>
						<a
							href={url}
							download
							target='_blank'
							rel='noopener noreferrer'
							className='flex cursor-pointer items-center gap-2'
						>
							<Download size={14} />
							Download
						</a>
					</DropdownMenuItem>
					{SPEEDS.map((value) => (
						<DropdownMenuItem
							key={value}
							onSelect={() => changeSpeed(value)}
							className='flex cursor-pointer items-center justify-between'
						>
							<span>Speed {value}x</span>
							{speed === value && <span className='text-[#641368]'>✓</span>}
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
};

const extensionOf = (url: string, name?: string) => {
	const source = name || url.split('?')[0];
	const ext = source.includes('.') ? source.split('.').pop() : '';
	return (ext || '').toUpperCase().slice(0, 5);
};

const RenderAttachment = ({ file, url, name }: RenderAttachmentProps) => {
	switch (file) {
		case 'video':
			return (
				<video
					className='w-[240px] max-w-full rounded-lg bg-black'
					src={url}
					preload='metadata'
					controls
					playsInline
				/>
			);

		case 'image':
			return (
				<a
					href={url}
					target='_blank'
					rel='noopener noreferrer'
					className='block'
				>
					<img
						src={url}
						alt={name || 'Attachment'}
						className='max-h-[220px] w-auto max-w-[240px] rounded-lg object-cover'
					/>
				</a>
			);

		case 'audio':
			return <AudioPlayer url={url} />;

		default: {
			const ext = extensionOf(url, name);
			return (
				<a
					href={url}
					target='_blank'
					rel='noopener noreferrer'
					download={name || true}
					className='flex w-[240px] max-w-full items-center gap-3 rounded-lg border border-purple-100 bg-white/80 p-2.5 text-left no-underline hover:bg-purple-50'
				>
					<span className='flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md bg-[#641368] text-white'>
						<FileText size={20} />
					</span>
					<span className='min-w-0 flex-1'>
						<span className='block truncate text-sm font-medium text-gray-900'>{name || (ext ? `${ext} document` : 'Document')}</span>
						<span className='block text-[11px] text-gray-500'>{ext || 'FILE'} · Tap to open</span>
					</span>
					<Download
						size={16}
						className='flex-shrink-0 text-gray-500'
					/>
				</a>
			);
		}
	}
};

export default RenderAttachment;
