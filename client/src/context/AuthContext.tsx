import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, getToken, setToken } from '~/lib/api';
import type { User } from '~/types';

interface AuthValue {
	user: User | null;
	loading: boolean;
	token: string | null;
	login: (email: string, password: string) => Promise<void>;
	register: (name: string, email: string, password: string) => Promise<void>;
	logout: () => void;
	updateUser: (user: User) => void;
}

const AuthContext = createContext<AuthValue | null>(null);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
	const queryClient = useQueryClient();
	const [token, setTokenState] = useState<string | null>(getToken());
	const [user, setUser] = useState<User | null>(null);
	const [loading, setLoading] = useState<boolean>(!!getToken());

	const start = useCallback((nextToken: string, nextUser: User) => {
		setToken(nextToken);
		setTokenState(nextToken);
		setUser(nextUser);
	}, []);

	const logout = useCallback(() => {
		setToken(null);
		setTokenState(null);
		setUser(null);
		queryClient.clear();
	}, [queryClient]);

	// Who am I? (when the app opens with a saved login)
	useEffect(() => {
		if (!getToken()) return;
		api
			.get('/auth/me')
			.then(({ data }) => setUser(data.user))
			.catch(() => logout())
			.finally(() => setLoading(false));
	}, [logout]);

	const value = useMemo<AuthValue>(
		() => ({
			user,
			token,
			loading,
			logout,
			login: async (email, password) => {
				const { data } = await api.post('/auth/login', { email, password });
				start(data.token, data.user);
			},
			register: async (name, email, password) => {
				const { data } = await api.post('/auth/register', { name, email, password });
				start(data.token, data.user);
			},
			updateUser: setUser,
		}),
		[user, token, loading, logout, start]
	);

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
	const ctx = useContext(AuthContext);
	if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
	return ctx;
};
