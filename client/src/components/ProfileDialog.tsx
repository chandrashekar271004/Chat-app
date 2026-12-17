import { useEffect, useRef, useState, type FormEvent, type ChangeEvent } from 'react';
import { Camera, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '~/components/ui/dialog';
import { useAuth } from '~/context/AuthContext';
import { api, errorMessage, fileUrl } from '~/lib/api';
import type { User } from '~/types';

const MAX_AVATAR_BYTES = 20 * 1024 * 1024;
const DEFAULT_AVATAR = '/assets/person.jpg';

export const ProfileDialog = ({ onClose }: { onClose: () => void }) => {
	const { user, updateUser } = useAuth();
	const [name, setName] = useState(user?.name ?? '');
	const [about, setAbout] = useState(user?.about ?? '');
	const [avatar, setAvatar] = useState<File | null>(null);
	const [previewUrl, setPreviewUrl] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);
	const objectUrl = useRef<string | null>(null);

	useEffect(() => () => {
		if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
	}, []);

	const chooseAvatar = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0] ?? null;
		event.target.value = '';
		if (!file) return;
		if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
			toast.error('Choose a supported image file');
			return;
		}
		if (file.size > MAX_AVATAR_BYTES) {
			toast.error('Images must be 20 MB or smaller');
			return;
		}
		if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
		objectUrl.current = URL.createObjectURL(file);
		setPreviewUrl(objectUrl.current);
		setAvatar(file);
	};

	const close = () => {
		if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
		objectUrl.current = null;
		onClose();
	};

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const form = new FormData();
		form.append('name', name);
		form.append('about', about);
		if (avatar) form.append('avatar', avatar);
		setSaving(true);
		try {
			const { data } = await api.patch<{ user: User }>('/users/me', form);
			updateUser(data.user);
			toast.success('Profile updated');
			close();
		} catch (err) {
			toast.error(errorMessage(err, 'Could not update profile'));
		} finally {
			setSaving(false);
		}
	};

	if (!user) return null;

	return (
		<Dialog open onOpenChange={(open) => !open && close()}>
			<DialogContent className='max-h-[85dvh] overflow-y-auto rounded-2xl border-purple-100 sm:max-w-md'>
				<div>
					<DialogTitle className='text-xl font-bold text-[#641368]'>Edit profile</DialogTitle>
					<p className='mt-1 text-sm text-gray-500'>Update your name, about, and profile photo.</p>
				</div>
				<form onSubmit={save} className='space-y-4'>
					<div className='flex flex-col items-center gap-2'>
						<img
							src={previewUrl || (user.avatarUrl ? fileUrl(user.avatarUrl) : DEFAULT_AVATAR)}
							alt='Profile preview'
							className='h-24 w-24 rounded-full object-cover'
							onError={(event) => {
								event.currentTarget.src = DEFAULT_AVATAR;
							}}
						/>
						<input ref={fileInput} type='file' accept='image/*' className='hidden' onChange={chooseAvatar} />
						<Button type='button' variant='outline' onClick={() => fileInput.current?.click()} className='gap-2'>
							<Camera size={16} />
							Change photo
						</Button>
					</div>
					<label className='block space-y-1.5 text-sm font-medium text-gray-700'>
						Name
						<input
							value={name}
							onChange={(event) => setName(event.target.value)}
							maxLength={60}
							required
							className='h-10 w-full rounded-md border border-gray-200 px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-purple-300'
						/>
					</label>
					<label className='block space-y-1.5 text-sm font-medium text-gray-700'>
						About
						<textarea
							value={about}
							onChange={(event) => setAbout(event.target.value)}
							maxLength={140}
							rows={3}
							className='w-full resize-none rounded-md border border-gray-200 px-3 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-purple-300'
						/>
						<span className='block text-right text-xs font-normal text-gray-500'>{about.length}/140</span>
					</label>
					<div className='flex justify-end gap-2'>
						<Button type='button' variant='outline' onClick={close} disabled={saving}>
							Cancel
						</Button>
						<Button type='submit' disabled={saving || !name.trim()} className='min-w-24 bg-[#641368] hover:bg-[#7a1a7e]'>
							{saving ? <Loader2 className='h-4 w-4 animate-spin' /> : 'Save'}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
};
