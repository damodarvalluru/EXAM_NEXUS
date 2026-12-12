import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  AuthenticatedResult,
  LoginResult,
  StepUpResult,
  UserView,
} from '@examnexus/shared';
import {
  ApiError,
  apiGet,
  apiPost,
  getAccessToken,
  publicPost,
  setAccessToken,
  subscribeAccessToken,
} from '../../lib/api-client';
import { queryClient } from '../../lib/query-client';

type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

interface AuthContextValue {
  user: UserView | null;
  status: AuthStatus;
  challengeToken: string | null;
  login: (
    identifier: string,
    password: string,
    organisationSlug?: string,
    context?: { accountType: 'ORG_ADMIN' | 'ORG_USER'; roleName?: string; departmentCode?: string },
  ) => Promise<LoginResult>;
  firstLoginPasswordChange: (currentPassword: string, newPassword: string) => Promise<LoginResult>;
  firebaseLogin: (idToken: string) => Promise<LoginResult>;
  pinLogin: (identifier: string, pin: string) => Promise<LoginResult>;
  adminLogin: (credentials: { password?: string; pin?: string }) => Promise<LoginResult>;
  changeAdminCredentials: (input: {
    currentSecret: string;
    newPassword?: string;
    newPin?: string;
  }) => Promise<{ requiresRelogin: true }>;
  verifyMfa: (code?: string, recoveryCode?: string) => Promise<AuthenticatedResult>;
  stepUp: (input: { password?: string; pin?: string; code?: string }) => Promise<StepUpResult>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function applyAuthenticated(result: AuthenticatedResult): void {
  setAccessToken(result.accessToken);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserView | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [challengeToken, setChallengeToken] = useState<string | null>(null);

  const loadCurrentUser = useCallback(async (): Promise<boolean> => {
    try {
      const current = await apiGet<UserView>('/auth/me');
      setUser(current);
      setStatus('authenticated');
      return true;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.code === 'UNAUTHENTICATED')) {
        setUser(null);
        setStatus('unauthenticated');
        setAccessToken(null);
        return true;
      }
      if (!(error instanceof ApiError) && !(error instanceof TypeError)) {
        setUser(null);
        setStatus('unauthenticated');
        setAccessToken(null);
        return true;
      }
      setStatus((current) => current === 'authenticated' ? current : 'loading');
      return false;
    }
  }, []);

  const refreshUser = useCallback(async () => {
    await loadCurrentUser();
  }, [loadCurrentUser]);

  useEffect(() => {
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryCount = 0;

    const restore = async () => {
      const complete = await loadCurrentUser();
      if (!active || complete) return;
      const delay = Math.min(30_000, 1_000 * 2 ** retryCount);
      retryCount += 1;
      retryTimer = setTimeout(() => void restore(), delay);
    };

    const retryWhenOnline = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryCount = 0;
      void restore();
    };

    void restore();
    window.addEventListener('online', retryWhenOnline);
    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('online', retryWhenOnline);
    };
  }, [loadCurrentUser]);

  useEffect(
    () =>
      subscribeAccessToken(() => {
        if (!getAccessToken()) {
          setUser(null);
          setStatus('unauthenticated');
        }
      }),
    [],
  );

  const acceptLoginResult = useCallback((result: LoginResult): LoginResult => {
    if (result.status === 'AUTHENTICATED') {
      setChallengeToken(null);
      applyAuthenticated(result);
      setUser(result.user);
      setStatus('authenticated');
    } else {
      setChallengeToken(result.challengeToken);
    }
    return result;
  }, []);

  const login = useCallback(
    async (
      identifier: string,
      password: string,
      organisationSlug?: string,
      context?: { accountType: 'ORG_ADMIN' | 'ORG_USER'; roleName?: string; departmentCode?: string },
    ) =>
      acceptLoginResult(
        await publicPost<LoginResult>('/auth/login', {
          identifier,
          password,
          ...(organisationSlug?.trim() ? { organisationSlug: organisationSlug.trim() } : {}),
          ...(context ?? {}),
        }),
      ),
    [acceptLoginResult],
  );

  const firstLoginPasswordChange = useCallback(
    async (currentPassword: string, newPassword: string) =>
      acceptLoginResult(
        await apiPost<LoginResult>('/auth/password/first-login', {
          currentPassword,
          newPassword,
        }),
      ),
    [acceptLoginResult],
  );

  const firebaseLogin = useCallback(
    async (idToken: string) =>
      acceptLoginResult(await publicPost<LoginResult>('/auth/firebase', { idToken })),
    [acceptLoginResult],
  );

  const pinLogin = useCallback(
    async (identifier: string, pin: string) =>
      acceptLoginResult(await publicPost<LoginResult>('/auth/pin', { identifier, pin })),
    [acceptLoginResult],
  );

  const adminLogin = useCallback(
    async (credentials: { password?: string; pin?: string }) =>
      acceptLoginResult(await publicPost<LoginResult>('/auth/admin/login', credentials)),
    [acceptLoginResult],
  );

  const changeAdminCredentials = useCallback(
    async (input: { currentSecret: string; newPassword?: string; newPin?: string }) => {
      const result = await apiPost<{ requiresRelogin: true }>('/auth/admin/credentials', input);
      setAccessToken(null);
      setChallengeToken(null);
      setUser(null);
      setStatus('unauthenticated');
      queryClient.clear();
      return result;
    },
    [],
  );

  const verifyMfa = useCallback(async (code?: string, recoveryCode?: string) => {
    if (!challengeToken) throw new Error('No MFA challenge is active. Sign in again.');
    const result = await publicPost<AuthenticatedResult>('/auth/mfa/verify', {
      challengeToken,
      ...(code ? { code } : {}),
      ...(recoveryCode ? { recoveryCode } : {}),
    });
    applyAuthenticated(result);
    setChallengeToken(null);
    setUser(result.user);
    setStatus('authenticated');
    return result;
  }, [challengeToken]);

  const stepUp = useCallback(async (input: { password?: string; pin?: string; code?: string }) => {
    const result = await apiPost<StepUpResult>('/auth/step-up', input);
    setAccessToken(result.accessToken);
    return result;
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiPost('/auth/logout');
    } catch {
      // Clear local state even when the server session is already gone.
    }
    setAccessToken(null);
    setChallengeToken(null);
    queryClient.clear();
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      status,
      challengeToken,
      login,
      firstLoginPasswordChange,
      firebaseLogin,
      pinLogin,
      adminLogin,
      changeAdminCredentials,
      verifyMfa,
      stepUp,
      logout,
      refreshUser,
    }),
    [
      user,
      status,
      challengeToken,
      login,
      firstLoginPasswordChange,
      firebaseLogin,
      pinLogin,
      adminLogin,
      changeAdminCredentials,
      verifyMfa,
      stepUp,
      logout,
      refreshUser,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
