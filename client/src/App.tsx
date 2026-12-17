import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '~/context/AuthContext';
import { EncryptionProvider } from '~/context/EncryptionContext';
import { SocketProvider } from '~/context/SocketContext';
import SigninWithEmail from '~/pages/signin/route';
import { ChatsPage } from '~/pages/ChatsPage';

const RequireAuth = ({ children }: { children: ReactNode }) => {
	const { user, loading } = useAuth();
	if (loading)
		return (
			<div className='flex h-full items-center justify-center'>
				<Loader2 className='animate-spin text-purple-500' />
			</div>
		);
	return user ? <SocketProvider><EncryptionProvider>{children}</EncryptionProvider></SocketProvider> : <Navigate to='/signin' replace />;
};

export const App = () => (
	<Routes>
		<Route path='/signin' element={<SigninWithEmail />} />
		<Route path='/signup' element={<SigninWithEmail initialTab='signup' />} />
		<Route path='/login' element={<Navigate to='/signin' replace />} />
		<Route path='/register' element={<Navigate to='/signup' replace />} />
		<Route path='/chats' element={<RequireAuth><ChatsPage /></RequireAuth>} />
		<Route path='/chats/:chatId' element={<RequireAuth><ChatsPage /></RequireAuth>} />
		<Route path='*' element={<Navigate to='/chats' replace />} />
	</Routes>
);
