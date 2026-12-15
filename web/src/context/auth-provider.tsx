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
  /** Local-login relogin email for the admin, or null for SSO-only accounts. */
  adminReloginEmail?: string | null;
}

const ACTIVE_USERNAME_KEY = 'faims.activeUsername';
const IMPERSONATION_KEY = 'faims.impersonation';

function readActiveUsername(): string | undefined {
  const raw = sessionStorage.getItem(ACTIVE_USERNAME_KEY)?.trim();
  return raw || undefined;
}

function writeActiveUsername(username?: string | null): void {
  const trimmed = username?.trim();
  if (trimmed) {
    sessionStorage.setItem(ACTIVE_USERNAME_KEY, trimmed);
  } else {
    sessionStorage.removeItem(ACTIVE_USERNAME_KEY);
  }
}

function readImpersonationMemory(): ImpersonationMemory | null {
  const raw = sessionStorage.getItem(IMPERSONATION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ImpersonationMemory>;
    if (
      typeof parsed.adminUsername === 'string' &&
      parsed.adminUsername.length > 0 &&
      typeof parsed.targetUsername === 'string' &&
      parsed.targetUsername.length > 0
    ) {
      return {
        adminUsername: parsed.adminUsername,
        targetUsername: parsed.targetUsername,
        adminDisplayName:
          typeof parsed.adminDisplayName === 'string'
            ? parsed.adminDisplayName
            : null,
        adminReloginEmail:
          typeof parsed.adminReloginEmail === 'string'
            ? parsed.adminReloginEmail
            : null,
      };
    }
  } catch {
    // Malformed bookmark — drop it below.
  }
  sessionStorage.removeItem(IMPERSONATION_KEY);
  return null;
}

function writeImpersonationMemory(memory: ImpersonationMemory | null): void {
  if (memory) {
    sessionStorage.setItem(IMPERSONATION_KEY, JSON.stringify(memory));
  } else {
    sessionStorage.removeItem(IMPERSONATION_KEY);
  }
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
  const [user, setUserState] = useState<User | null>(null);
  const [impersonation, setImpersonationState] =
    useState<ImpersonationMemory | null>(() => readImpersonationMemory());
  const [bootstrapping, setBootstrapping] = useState(true);
  const bootstrapRef = useRef<Promise<boolean> | null>(null);
  const userRef = useRef<User | null>(null);
  const impersonationRef = useRef<ImpersonationMemory | null>(impersonation);
  const stopImpersonationRef = useRef<() => Promise<void>>(async () => {});
  userRef.current = user;
  impersonationRef.current = impersonation;

  const setUser = useCallback((next: User | null) => {
    userRef.current = next;
    if (next?.decodedToken?.username) {
      writeActiveUsername(next.decodedToken.username);
    }
    setUserState(next);
  }, []);

  const setImpersonation = useCallback((next: ImpersonationMemory | null) => {
    impersonationRef.current = next;
    writeImpersonationMemory(next);
    setImpersonationState(next);
  }, []);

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
        setImpersonation(null);
        setUser(session);
        clearReloginEmail();
        setBootstrapping(false);
        return {status: 'success', message: ''};
      } catch (e) {
        return {status: 'error', message: 'Error fetching user ' + e};
      }
    },
    [setImpersonation, setUser]
  );

  const bootstrap = useCallback(() => {
    const current = userRef.current;
    if (current && !isUserExpired(current)) {
      setBootstrapping(false);
      return Promise.resolve(true);
    }
    if (bootstrapRef.current) {
      return bootstrapRef.current;
    }
    const promise = (async () => {
      try {
        const memory = impersonationRef.current ?? readImpersonationMemory();
        if (memory) {
          try {
            const token = await refreshAccessToken(memory.targetUsername);
            const session = await sessionFromAccessToken(token);
            setUser(session);
            setImpersonation(memory);
            clearReloginEmail();
            return true;
          } catch {
            // Impersonation cookie expired across reload; return to the admin.
            setImpersonation(null);
            writeActiveUsername(memory.adminUsername);
            try {
              const adminToken = await refreshAccessToken(memory.adminUsername);
              const adminSession = await sessionFromAccessToken(adminToken);
              setUser(adminSession);
              clearReloginEmail();
              return true;
            } catch {
              stashReloginEmail(memory.adminReloginEmail);
              writeActiveUsername(null);
              setUser(null);
              return false;
            }
          }
        }

        const hint = readActiveUsername();
        let token: string;
        try {
          token = await refreshAccessToken(hint);
        } catch (err) {
          if (!hint) {
            throw err;
          }
          // Tab bookmark may be stale after another tab switched users.
          writeActiveUsername(null);
          token = await refreshAccessToken();
        }
        const session = await sessionFromAccessToken(token);
        setUser(session);
        clearReloginEmail();
        return true;
      } catch {
        writeActiveUsername(null);
        setUser(null);
        return false;
      } finally {
        setBootstrapping(false);
      }
    })().finally(() => {
      if (bootstrapRef.current === promise) {
        bootstrapRef.current = null;
      }
    });
    bootstrapRef.current = promise;
    return promise;
  }, [setImpersonation, setUser]);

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
      writeActiveUsername(null);
      setUser(null);
      return {status: 'error', message: 'Refresh token failed'};
    }
  }, [setUser]);

  const logout = useCallback(async () => {
    const current = userRef.current;
    const memory = impersonationRef.current;
    try {
      if (memory) {
        await logoutCookieSession(memory.targetUsername, current?.token);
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
    writeActiveUsername(null);
    setImpersonation(null);
    setUser(null);
    window.location.href = config.webUrl;
  }, [setImpersonation, setUser]);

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
        adminReloginEmail: loginIdentifierFromUser(admin.user) ?? null,
      });
      writeActiveUsername(targetUsername);
      window.location.href = config.webHomeUrl;
      return {status: 'success', message: ''};
    },
    [getUserDetails, setImpersonation, setUser]
  );

  const stopImpersonation = useCallback(async () => {
    const memory = impersonationRef.current;
    const current = userRef.current;
    setImpersonation(null);
    if (!memory) {
      return;
    }

    writeActiveUsername(memory.adminUsername);
    try {
      await logoutCookieSession(memory.targetUsername, current?.token);
    } catch {
      // The impersonation cookie may already be gone.
    }

    try {
      const token = await refreshAccessToken(memory.adminUsername);
      const session = await sessionFromAccessToken(token);
      setUser(session);
      window.location.href = config.webUrl;
    } catch {
      stashReloginEmail(memory.adminReloginEmail);
      writeActiveUsername(null);
      setUser(null);
      window.location.href = config.webUrl;
    }
  }, [setImpersonation, setUser]);
  stopImpersonationRef.current = stopImpersonation;

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    const intervalId = setInterval(() => {
      void refreshToken();
    }, config.refreshIntervalMs);
    return () => clearInterval(intervalId);
  }, [isAuthenticated, refreshToken]);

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

/**
 * Custom hook to access the authentication context.
 * @returns {AuthContext} The current authentication context value.
 * @throws Will throw an error if used outside of an AuthProvider.
 */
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
  if (exchangeToken) {
    try {
      const access = await exchangeAccessToken(exchangeToken);
      writeImpersonationMemory(null);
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
