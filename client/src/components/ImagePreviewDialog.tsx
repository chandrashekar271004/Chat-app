import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '~/components/ui/dialog';

const MAX_IMAGES = 5;

interface ImagePreview {
	id: number;
	file: File;
	url: string | null;
}

interface ImagePreviewDialogProps {
	open: boolean;
	initialFiles: File[];
	onOpenChange: (open: boolean) => void;
	onSend: (files: File[], caption: string) => void;
}

export const ImagePreviewDialog = ({ open, initialFiles, onOpenChange, onSend }: ImagePreviewDialogProps) => {
	const [images, setImages] = useState<ImagePreview[]>(() =>
		initialFiles.slice(0, MAX_IMAGES).map((file, index) => ({ id: index, file, url: null }))
	);
	const [caption, setCaption] = useState('');
	const [notice, setNotice] = useState(initialFiles.length > MAX_IMAGES ? `You can send up to ${MAX_IMAGES} images.` : '');
	const fileInput = useRef<HTMLInputElement>(null);
	const nextId = useRef(Math.min(initialFiles.length, MAX_IMAGES));
	const activeUrls = useRef(new Set<string>());

	const releasePreviewUrls = () => {
		activeUrls.current.forEach((url) => URL.revokeObjectURL(url));
		activeUrls.current.clear();
	};

	useEffect(() => {
		if (!open) return;
		releasePreviewUrls();
		setImages(initialFiles.slice(0, MAX_IMAGES).map((file, index) => ({ id: index, file, url: null })));
		setCaption('');
		setNotice(initialFiles.length > MAX_IMAGES ? `You can send up to ${MAX_IMAGES} images.` : '');
		nextId.current = Math.min(initialFiles.length, MAX_IMAGES);
		return releasePreviewUrls;
	}, [open, initialFiles]);

	useEffect(() => {
		if (!open) return;
		const previews = images.map((image) => {
			if (image.url) return image;
			const url = URL.createObjectURL(image.file);
			activeUrls.current.add(url);
			return { ...image, url };
		});
		if (previews.some((image, index) => image !== images[index])) setImages(previews);
	}, [images, open]);

	const removeImage = (image: ImagePreview) => {
		if (image.url) {
			URL.revokeObjectURL(image.url);
			activeUrls.current.delete(image.url);
		}
		setImages((current) => current.filter(({ id }) => id !== image.id));
	};

	const addImages = (event: ChangeEvent<HTMLInputElement>) => {
		const selected = Array.from(event.target.files ?? []);
		event.target.value = '';
		if (!selected.length) return;

		const valid = selected.filter((file) => file.type.startsWith('image/') && file.type !== 'image/svg+xml');
		const remaining = Math.max(0, MAX_IMAGES - images.length);
		const added = valid.slice(0, remaining).map((file) => {
			const url = URL.createObjectURL(file);
			activeUrls.current.add(url);
			return { id: nextId.current++, file, url };
		});
		if (added.length) setImages((current) => [...current, ...added]);

		const rejectedCount = selected.length - valid.length;
		const overflowCount = valid.length - added.length;
		setNotice(
			rejectedCount
				? 'Choose image files other than SVG.'
				: overflowCount
					? `You can add up to ${MAX_IMAGES} images.`
					: ''
		);
	};

	const send = () => {
		onSend(images.map(({ file }) => file), caption.trim());
		onOpenChange(false);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className='max-h-[85dvh] overflow-y-auto rounded-2xl border-purple-100 sm:max-w-xl'>
				<div className='space-y-1'>
					<DialogTitle className='text-xl font-bold text-[#641368]'>Send images</DialogTitle>
					<DialogDescription>Review your images and add an optional caption.</DialogDescription>
				</div>
				<div className='space-y-4'>
					<ul aria-label='Image previews' className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
						{images.map((image, index) => (
							<li key={image.id} className='relative aspect-square overflow-hidden rounded-xl border border-purple-100 bg-purple-50'>
								{image.url && <img src={image.url} alt={`Image ${index + 1}${image.file.name ? `: ${image.file.name}` : ''}`} className='h-full w-full object-contain' />}
								<button
									type='button'
									onClick={() => removeImage(image)}
									aria-label={`Remove ${image.file.name || `image ${index + 1}`}`}
									className='absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white'
								>
									<X size={18} aria-hidden='true' />
								</button>
							</li>
						))}
					</ul>
					<input ref={fileInput} type='file' accept='image/*' multiple className='sr-only' onChange={addImages} aria-label='Add images' />
					<Button
						type='button'
						variant='outline'
						onClick={() => fileInput.current?.click()}
						disabled={images.length >= MAX_IMAGES}
						className='w-full gap-2'
					>
						<ImagePlus size={18} />
						Add more images
					</Button>
					{notice && <p role='status' className='text-sm text-red-600'>{notice}</p>}
					<label className='block space-y-1.5 text-sm font-medium text-gray-700'>
						Caption
						<textarea
							value={caption}
							onChange={(event) => setCaption(event.target.value)}
							maxLength={1000}
							rows={3}
							aria-label='Caption'
							placeholder='Write a caption…'
							className='w-full resize-y rounded-md border border-gray-200 px-3 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-purple-300'
						/>
					</label>
					<div className='flex justify-end gap-2'>
						<Button type='button' variant='outline' onClick={() => onOpenChange(false)}>Cancel</Button>
						<Button type='button' onClick={send} disabled={images.length === 0} className='bg-[#641368] hover:bg-[#7a1a7e]'>
							Send {images.length > 0 ? `${images.length} image${images.length === 1 ? '' : 's'}` : 'images'}
						</Button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
};
