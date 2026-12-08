/**
 * Auth Context
 * ------------
 * Session state, login/register/logout, and role helpers.
 * Combines TimeTrack's enterprise session management with Base44's auth helpers.
 */

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from 'react';
import {
  authApi,
  setAuthBearerToken,
  registerSessionHandler,
  suppressUnauthenticatedErrors,
  type CurrentUser,
  type SessionErrorCode,
} from '../services/api';
import { postToNativeShell } from '../utils/nativeNotify';

interface AuthContextValue {
  user: CurrentUser | null;
  isAuthenticated: boolean;
  loading: boolean;
  sessionError: { code: SessionErrorCode; message: string } | null;
  clearSessionError: () => void;
  login: (email: string, password: string) => Promise<CurrentUser>;
  register: (data: {
    email: string;
    password: string;
    fullName?: string;
    phone?: string;
  }) => Promise<CurrentUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  adoptSession: (user: CurrentUser, token?: string) => void;
  navigateToLogin: (returnTo?: string) => void;
  isMaster: boolean;
  isAdmin: boolean;
  isManager: boolean;
  isCustomer: boolean;
  isEmployee: boolean;
  isBusinessUser: boolean;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<{
    code: SessionErrorCode;
    message: string;
  } | null>(null);

  const hadSessionRef = useRef(false);
  const loggingOutRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const res = await authApi.session();
      if (res.authenticated && res.user) {
        hadSessionRef.current = true;
        // X1 sliding session: the server reissued an expiring token — adopt it
        // for Bearer (mobile) use and hand it to the native shell.
        if (res.token) {
          setAuthBearerToken(res.token);
          postToNativeShell({ type: 'AUTH_TOKEN', token: res.token, email: res.user.email });
        }
        setUser(res.user);
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    registerSessionHandler((code, message) => {
      if (code === 'UNAUTHENTICATED' && !hadSessionRef.current) return;
      if (code === 'UNAUTHENTICATED' && loggingOutRef.current) return;
      setSessionError({ code, message });
      hadSessionRef.current = false;
      setUser(null);
    });
    return () => registerSessionHandler(null);
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await authApi.login(email, password);
    if (res.token) {
      setAuthBearerToken(res.token);
      postToNativeShell({ type: 'AUTH_TOKEN', token: res.token, email: res.user.email });
    }
    hadSessionRef.current = true;
    setSessionError(null);
    setUser(res.user);
    return res.user;
  }, []);

  const register = useCallback(
    async (data: { email: string; password: string; fullName?: string; phone?: string }) => {
      const res = await authApi.register(data);
      if (res.token) {
        setAuthBearerToken(res.token);
        postToNativeShell({ type: 'AUTH_TOKEN', token: res.token, email: res.user.email });
      }
      hadSessionRef.current = true;
      setSessionError(null);
      setUser(res.user);
      return res.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    loggingOutRef.current = true;
    const restore = suppressUnauthenticatedErrors();
    try {
      await authApi.logout();
    } catch {
      // non-fatal
    } finally {
      setAuthBearerToken(null);
      postToNativeShell({ type: 'SIGN_OUT' });
      hadSessionRef.current = false;
      setSessionError(null);
      setUser(null);
      restore();
      setTimeout(() => {
        loggingOutRef.current = false;
      }, 1500);
    }
  }, []);

  const navigateToLogin = useCallback((returnTo?: string) => {
    const target = returnTo || window.location.pathname + window.location.search;
    const suffix = target && target !== '/' ? `?returnTo=${encodeURIComponent(target)}` : '';
    window.location.href = `/login${suffix}`;
  }, []);

  // P3′: adopt a session minted by OTP verification without a page navigation.
  const adoptSession = useCallback((nextUser: CurrentUser, token?: string) => {
    if (token) {
      setAuthBearerToken(token);
      postToNativeShell({ type: 'AUTH_TOKEN', token, email: nextUser.email });
    }
    hadSessionRef.current = true;
    setSessionError(null);
    setUser(nextUser);
  }, []);

  const clearSessionError = useCallback(() => setSessionError(null), []);

  const value: AuthContextValue = {
    user,
    isAuthenticated: Boolean(user),
    loading,
    sessionError,
    clearSessionError,
    login,
    register,
    logout,
    refresh,
    adoptSession,
    navigateToLogin,
    isMaster: user?.role === 'master',
    isAdmin: user?.role === 'admin' || user?.role === 'master',
    isManager: user?.role === 'manager',
    isCustomer: user?.role === 'customer',
    isEmployee: user?.role === 'employee',
    isBusinessUser:
      Boolean(user?.providerId) &&
      (user?.role === 'admin' || user?.role === 'manager' || user?.role === 'employee'),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
