// SPDX-License-Identifier: Apache-2.0
import {config} from '@/constants';
import {getCurrentUser} from '@/hooks/queries';
import {
  APP_TOKEN_AUDIENCE,
  AppTokenContents,
  appTokenPayloadSchema,
  GetCurrentUserResponse,
  PutLogoutInput,
} from '@faims3/data-model';
import {
  clearReloginEmail,
  loginIdentifierFromUser,
  stashReloginEmail,
} from '@/lib/signin';
import {nowMs} from '@/lib/time';
import {jwtDecode} from 'jwt-decode';
import {createContext, useContext, useEffect, useState} from 'react';

/**
 * Authenticated session: JWT plus the user payload from GET /api/users/current
 * ({@link GetCurrentUserResponse} — no raw `profiles`; admin list rows use {@link GetListAllUsersItem}).
 */
export interface User {
  user: GetCurrentUserResponse;
  token: string;
  refreshToken: string;
  decodedToken: AppTokenContents | null;
}

export interface AuthContext {
  isAuthenticated: boolean;
  isExpired: () => boolean;
  getUserDetails: (
    token?: string,
    refreshToken?: string
  ) => Promise<{
    status: 'success' | 'error';
    message: string;
  }>;
  logout: () => void;
  user: User | null;
  refreshToken: () => Promise<{status: string; message: string}>;
  /** True when the current session is an impersonation session. */
  isImpersonating: boolean;
  /** Display name (or email/id) of the admin who initiated impersonation. */
  impersonatorName: string | null;
  /**
   * Begin impersonating a user given an impersonation token pair. Stashes the
   * current (admin) session so it can be restored via {@link stopImpersonation}.
   */
  startImpersonation: (
    token: string,
    refreshToken: string
  ) => Promise<{status: 'success' | 'error'; message: string}>;
  /** End impersonation and restore the stashed admin session. */
  stopImpersonation: () => void;
}

const AuthContext = createContext<AuthContext | null>(null);

const key = 'user';
// Separate storage slot holding the admin session while impersonating, so it
// can be restored when impersonation ends.
const impersonatorKey = 'impersonator';

/**
 * Decodes a Mode 1 Application JWT string into AppTokenContents.
 * @param {string} token - The JWT token to decode.
 * @returns {AppTokenContents | null} The decoded token or null if decoding fails.
 */
function decodeToken(token: string): AppTokenContents | null {
  try {
    const raw = jwtDecode<Record<string, unknown>>(token);
    const payload = appTokenPayloadSchema.parse(raw);

    if (payload.aud !== APP_TOKEN_AUDIENCE) {
      console.error('Unexpected token audience.');
      return null;
    }

    if (typeof raw.sub !== 'string' || !raw.sub) {
      console.error('Access token missing sub claim.');
      return null;
    }

    if (typeof raw.exp !== 'number') {
      console.error('Access token missing exp claim.');
      return null;
    }

    // Minute buffer is considered expired
    if (raw.exp * 1000 < nowMs() - 60 * 1000) {
      console.error('Access token has expired.');
      return null;
    }

    return {
      username: raw.sub,
      server: payload.server,
      exp: raw.exp,
      impersonatingUserId: payload.impersonatingUserId,
    };
  } catch (e) {
    console.error('Failed to decode token:', e);
    return null;
  }
}

/**
 * Stores or removes the user object in/from localStorage.
 * @param {User | null} user - The user object to store or `null` to remove the user.
 */
function setStoredUser(user: User | null) {
  if (user) {
    localStorage.setItem(key, JSON.stringify(user));
  } else {
    localStorage.removeItem(key);
  }
}

/**
 * Get the current stored user
 * @returns The parsed user object from local storage
 */
export function getStoredUser(): User | null {
  const storedUser = localStorage.getItem(key);
  return parseUserJSON(storedUser);
}

/**
 * Stores or removes the stashed impersonator (admin) session in localStorage.
 */
function setStoredImpersonator(user: User | null) {
  if (user) {
    localStorage.setItem(impersonatorKey, JSON.stringify(user));
  } else {
    localStorage.removeItem(impersonatorKey);
  }
}

/**
 * Get the stashed impersonator (admin) session, if any.
 */
export function getStoredImpersonator(): User | null {
  return parseUserJSON(localStorage.getItem(impersonatorKey));
}

/**
 * Parse the stored user from localStorage.
 *
 * @returns the User object if we have a valid user or null if not
 */
export function parseUserJSON(storedUser: any): User | null {
  if (!storedUser) return null;

  try {
    const parsedUser = JSON.parse(storedUser);
    if (
      !parsedUser ||
      !parsedUser.user ||
      !Array.isArray(parsedUser.user.globalRoles) ||
      !parsedUser.user.capabilities
    ) {
      return null;
    }
    // Add decoded token to stored user if it exists
    if (parsedUser.token) {
      parsedUser.decodedToken = decodeToken(parsedUser.token);
    }
    return parsedUser;
  } catch (e) {
    console.error('Failed to parse stored user:', e);
    return null;
  }
}

export const isUserExpired = (user: User | null) => {
  // Safe backout if no token present
  if (!user || !user.decodedToken || !user.token) return true;
  // Consider a token expired if it's within 1 minute of expiry
  return user.decodedToken.exp * 1000 < nowMs();
};

/**
 * Provides authentication context to its children.
 * @param {{children: React.ReactNode}} props - The children components that will receive the auth context.
 * @returns {JSX.Element} The AuthProvider component.
 */
export function AuthProvider({children}: {children: React.ReactNode}) {
  const [user, setUser] = useState<User | null>(() => {
    return getStoredUser();
  });

  // The stashed admin session while impersonating (null when not impersonating).
  const [impersonator, setImpersonatorState] = useState<User | null>(() => {
    return getStoredImpersonator();
  });

  const isExpired = () => {
    return isUserExpired(user);
  };

  const isAuthenticated = !!user && !isExpired();
  const isImpersonating = !!impersonator;
  const impersonatorName =
    impersonator?.user.name ?? impersonator?.user.email ?? null;

  useEffect(() => {
    if (isAuthenticated) {
      refreshToken();

      const intervalId = setInterval(refreshToken, config.refreshIntervalMs);
      return () => clearInterval(intervalId);
    }
  }, [isAuthenticated]);

  /**
   * Logs out the user by removing the stored user object and setting the user to null.
   */
  const logout = async () => {
    if (user) {
      // Make a PUT to logout endpoint - we don't really care whether this
      // succeeds or fails - it's a client nicety to invalidate the refresh
      // token
      await fetch(`${config.apiUrl}/auth/logout`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify({
          refreshToken: user.refreshToken,
        } satisfies PutLogoutInput),
      });
      setStoredUser(null);
      setUser(null);
    }
    // Clear any impersonation stash on logout.
    setStoredImpersonator(null);
    setImpersonatorState(null);
    window.location.href = config.webUrl;
  };

  /**
   * Begin impersonating a user. Stashes the current (admin) session under a
   * separate key, then swaps the active session to the impersonated user using
   * the provided token pair. On failure, the stash is rolled back.
   */
  const startImpersonation = async (
    token: string,
    refresh: string
  ): Promise<{status: 'success' | 'error'; message: string}> => {
    // Do not allow nested impersonation - end the current one first.
    if (impersonator) {
      return {
        status: 'error',
        message:
          'Already impersonating a user. Return to your account before impersonating another.',
      };
    }

    const admin = user;
    if (!admin) {
      return {
        status: 'error',
        message: 'No active session to impersonate from',
      };
    }

    // Stash the admin session first so it can be restored.
    setStoredImpersonator(admin);
    setImpersonatorState(admin);

    // Swap the active session to the impersonated user.
    const {status, message} = await getUserDetails(token, refresh);

    if (status !== 'success') {
      // Roll back the stash and restore the admin session.
      setStoredImpersonator(null);
      setImpersonatorState(null);
      setStoredUser(admin);
      setUser(admin);
      return {status: 'error', message};
    }

    // Leave admin-only routes; home (`/`) redirects to `/teams`.
    window.location.href = config.webHomeUrl;
    return {status: 'success', message: ''};
  };

  /**
   * End impersonation and restore the stashed admin session. Reloads the app so
   * that all queries refetch under the restored session.
   */
  const stopImpersonation = () => {
    const admin = impersonator ?? getStoredImpersonator();
    setStoredImpersonator(null);
    setImpersonatorState(null);

    if (admin) {
      setStoredUser(admin);
      setUser(admin);
    }

    // Fresh reload so all cached queries refetch under the restored session.
    window.location.href = config.webUrl;
  };

  /**
   * Fetches the user details from the API and stores them in the user object.
   * @param {string} token - The token to use for authentication.
   * @param {string} refreshToken - The refresh token to use for authentication.
   * @returns {Promise<{status: string, message: string}>} A promise that resolves to an object containing the status and message.
   */
  const getUserDetails = async (
    token?: string,
    refreshToken = ''
  ): Promise<{status: 'error' | 'success'; message: string}> => {
    if (!token) return {status: 'error', message: 'No token provided'};

    try {
      const userData = await getCurrentUser({token});
      const decodedToken = decodeToken(token);

      const updatedUser: User = {
        user: userData,
        token,
        refreshToken,
        decodedToken,
      };

      setStoredUser(updatedUser);
      setUser(updatedUser);
      clearReloginEmail();

      return {status: 'success', message: ''};
    } catch (e) {
      return {status: 'error', message: 'Error fetching user ' + e};
    }
  };

  /**
   * Refreshes the user's token by making a POST request to the API.
   * @returns {Promise<{status: string, message: string}>} A promise that resolves to an object containing the status and message.
   */
  const refreshToken = async () => {
    if (!user) return {status: 'error', message: 'No user to refresh'};

    const response = await fetch(`${config.apiUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({refreshToken: user.refreshToken}),
    });

    if (!response.ok) {
      // If we were impersonating, an expired/failed impersonation session
      // should return the admin to their own account rather than logging out.
      if (getStoredImpersonator()) {
        stopImpersonation();
        return {
          status: 'error',
          message: 'Impersonation session ended; returned to your account.',
        };
      }

      stashReloginEmail(loginIdentifierFromUser(user.user));
      setStoredUser(null);
      setUser(null);

      return {status: 'error', message: 'Refresh token failed'};
    }

    const {token} = await response.json();
    const decodedToken = decodeToken(token);
    let userData = user.user;

    try {
      userData = await getCurrentUser({token});
    } catch (e) {
      console.error('Failed to fetch updated user data!', e);
    }

    const updatedUser: User = {
      user: userData,
      token,
      refreshToken: user.refreshToken,
      decodedToken,
    };

    setStoredUser(updatedUser);
    setUser(updatedUser);

    return {status: 'success', message: ''};
  };

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        user,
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
