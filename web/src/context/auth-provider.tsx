// SPDX-License-Identifier: Apache-2.0
import {config} from '@/constants';
import {getCurrentUser} from '@/hooks/queries';
import {
  decodeAndValidateToken,
  GetCurrentUserResponse,
  TokenContents,
  TokenPayload,
} from '@faims3/data-model';
import {
  clearReloginEmail,
  loginIdentifierFromUser,
  stashReloginEmail,
} from '@/lib/signin';
import {
  exchangeAccessToken,
  logoutCookieSession,
  purgeLegacyAuthStorage,
  refreshAccessToken,
} from '@/lib/cookie-auth';
import {nowMs} from '@/lib/time';
import {jwtDecode} from 'jwt-decode';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

/**
 * Authenticated session. The access token lives in memory. The refresh token
 * is an HttpOnly cookie and is not part of this object.
 */
export interface User {
  user: GetCurrentUserResponse;
  token: string;
  decodedToken: TokenContents | null;
}

/** Non-secret impersonation bookmark. Both cookies stay in the browser. */
export interface ImpersonationMemory {
  adminUsername: string;
  targetUsername: string;
  adminDisplayName: string | null;
}

export interface AuthContext {
  isAuthenticated: boolean;
  isExpired: () => boolean;
  /** True until the first cookie bootstrap or exchange finishes. */
  bootstrapping: boolean;
  /** Restore a session from the refresh cookie. Safe to call more than once. */
  bootstrap: () => Promise<boolean>;
  getUserDetails: (token?: string) => Promise<{
    status: 'success' | 'error';
    message: string;
  }>;
  logout: () => Promise<void>;
  user: User | null;
  refreshToken: () => Promise<{status: string; message: string}>;
  /** True when the current session is an impersonation session. */
  isImpersonating: boolean;
  /** Display name (or email/id) of the admin who initiated impersonation. */
  impersonatorName: string | null;
  /**
   * Begin impersonating a user. The server has already set the target user's
   * refresh cookie. Nothing secret is stashed.
   */
  startImpersonation: (token: string) => Promise<{
    status: 'success' | 'error';
    message: string;
  }>;
  /** End impersonation and resume the admin session. */
  stopImpersonation: () => Promise<void>;
}

const AuthContext = createContext<AuthContext | null>(null);

/**
 * Decodes a JWT token string into TokenContents.
 * @param {string} token - The JWT token to decode.
 * @returns {TokenContents | null} The decoded token or null if decoding fails.
 */
function decodeToken(token: string): TokenContents | null {
  try {
    const payload = jwtDecode<TokenPayload & {exp: number}>(token);

    if (payload.exp * 1000 < nowMs() - 60 * 1000) {
      console.error('Access token has expired.');
      return null;
    }

    return {...payload, ...decodeAndValidateToken(payload)};
  } catch (e) {
    console.error('Failed to decode token:', e);
    return null;
  }
}

export const isUserExpired = (user: User | null) => {
  if (!user || !user.decodedToken || !user.token) return true;
  return user.decodedToken.exp * 1000 < nowMs();
};

async function sessionFromAccessToken(token: string): Promise<User> {
  const userData = await getCurrentUser({token});
  return {
    user: userData,
    token,
    decodedToken: decodeToken(token),
  };
}

/**
 * Provides authentication context to its children.
 */
export function AuthProvider({children}: {children: React.ReactNode}) {
  const [user, setUser] = useState<User | null>(null);
  const [impersonation, setImpersonation] =
    useState<ImpersonationMemory | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const bootstrapRef = useRef<Promise<boolean> | null>(null);
  const userRef = useRef<User | null>(null);
  const impersonationRef = useRef<ImpersonationMemory | null>(null);
  const stopImpersonationRef = useRef<() => Promise<void>>(async () => {});
  userRef.current = user;
  impersonationRef.current = impersonation;

  const isExpired = () => isUserExpired(user);
  const isAuthenticated = !!user && !isExpired();
  const isImpersonating = !!impersonation;
  const impersonatorName = impersonation?.adminDisplayName ?? null;

  const getUserDetails = useCallback(
    async (
      token?: string
    ): Promise<{status: 'error' | 'success'; message: string}> => {
      if (!token) return {status: 'error', message: 'No token provided'};
      try {
        const session = await sessionFromAccessToken(token);
        setUser(session);
        clearReloginEmail();
        setBootstrapping(false);
        return {status: 'success', message: ''};
      } catch (e) {
        return {status: 'error', message: 'Error fetching user ' + e};
      }
    },
    []
  );

  const bootstrap = useCallback(() => {
    if (bootstrapRef.current) {
      return bootstrapRef.current;
    }
    purgeLegacyAuthStorage();
    const promise = (async () => {
      try {
        const token = await refreshAccessToken();
        const session = await sessionFromAccessToken(token);
        setUser(session);
        clearReloginEmail();
        return true;
      } catch {
        setUser(null);
        return false;
      } finally {
        setBootstrapping(false);
      }
    })();
    bootstrapRef.current = promise;
    return promise;
  }, []);

  const refreshToken = useCallback(async () => {
    const current = userRef.current;
    const username = current?.decodedToken?.username;
    if (!current || !username) {
      return {status: 'error', message: 'No user to refresh'};
    }

    try {
      const token = await refreshAccessToken(username);
      let userData = current.user;
      try {
        userData = await getCurrentUser({token});
      } catch (e) {
        console.error('Failed to fetch updated user data!', e);
      }
      const updated: User = {
        user: userData,
        token,
        decodedToken: decodeToken(token),
      };
      setUser(updated);
      return {status: 'success', message: ''};
    } catch {
      if (impersonationRef.current) {
        await stopImpersonationRef.current();
        return {
          status: 'error',
          message: 'Impersonation session ended; returned to your account.',
        };
      }
      stashReloginEmail(loginIdentifierFromUser(current.user));
      setUser(null);
      return {status: 'error', message: 'Refresh token failed'};
    }
  }, []);

  const logout = useCallback(async () => {
    const current = userRef.current;
    const memory = impersonationRef.current;
    try {
      if (memory && current) {
        await logoutCookieSession(memory.targetUsername, current.token);
        try {
          const adminToken = await refreshAccessToken(memory.adminUsername);
          await logoutCookieSession(memory.adminUsername, adminToken);
        } catch {
          // The admin cookie may already have expired.
        }
      } else if (current?.decodedToken?.username) {
        await logoutCookieSession(current.decodedToken.username, current.token);
      }
    } catch {
      // Logout is best-effort. The local session still ends.
    }
    setUser(null);
    setImpersonation(null);
    window.location.href = config.webUrl;
  }, []);

  const startImpersonation = useCallback(
    async (
      token: string
    ): Promise<{status: 'success' | 'error'; message: string}> => {
      if (impersonationRef.current) {
        return {
          status: 'error',
          message:
            'Already impersonating a user. Return to your account before impersonating another.',
        };
      }
      const admin = userRef.current;
      const adminUsername = admin?.decodedToken?.username;
      if (!admin || !adminUsername) {
        return {
          status: 'error',
          message: 'No active session to impersonate from',
        };
      }

      const {status, message} = await getUserDetails(token);
      if (status !== 'success') {
        return {status: 'error', message};
      }

      const targetUsername = decodeToken(token)?.username;
      if (!targetUsername) {
        setUser(admin);
        return {
          status: 'error',
          message: 'Impersonation token could not be read',
        };
      }

      setImpersonation({
        adminUsername,
        targetUsername,
        adminDisplayName: admin.user.name || admin.user.email || null,
      });
      window.location.href = config.webHomeUrl;
      return {status: 'success', message: ''};
    },
    [getUserDetails]
  );

  const stopImpersonation = useCallback(async () => {
    const memory = impersonationRef.current;
    const current = userRef.current;
    setImpersonation(null);
    if (!memory || !current) {
      return;
    }

    try {
      await logoutCookieSession(memory.targetUsername, current.token);
    } catch {
      // The impersonation cookie may already be gone.
    }

    try {
      const token = await refreshAccessToken(memory.adminUsername);
      const session = await sessionFromAccessToken(token);
      setUser(session);
      window.location.href = config.webUrl;
    } catch {
      stashReloginEmail(memory.adminUsername);
      setUser(null);
      window.location.href = config.webUrl;
    }
  }, []);
  stopImpersonationRef.current = stopImpersonation;

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    void refreshToken();
    const intervalId = setInterval(() => {
      void refreshToken();
    }, config.refreshIntervalMs);
    return () => clearInterval(intervalId);
  }, [isAuthenticated, refreshToken]);

  useEffect(() => {
    purgeLegacyAuthStorage();
  }, []);

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        user,
        bootstrapping,
        bootstrap,
        getUserDetails,
        logout,
        refreshToken,
        isExpired,
        isImpersonating,
        impersonatorName,
        startImpersonation,
        stopImpersonation,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

/** Exchange a login handoff, then decide whether the protected route can render. */
export async function enterProtectedRoute({
  exchangeToken,
  bootstrap,
  getUserDetails,
}: {
  exchangeToken?: string;
  bootstrap: () => Promise<boolean>;
  getUserDetails: AuthContext['getUserDetails'];
}): Promise<'allow' | 'signin'> {
  purgeLegacyAuthStorage();
  if (exchangeToken) {
    try {
      const access = await exchangeAccessToken(exchangeToken);
      const {status} = await getUserDetails(access);
      if (status === 'success') {
        const currentPath = window.location.pathname;
        window.history.replaceState(null, '', currentPath);
        return 'allow';
      }
    } catch (e) {
      console.error('Token exchange failed', e);
    }
    return 'signin';
  }

  const restored = await bootstrap();
  return restored ? 'allow' : 'signin';
}
