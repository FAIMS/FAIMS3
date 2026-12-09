// SPDX-License-Identifier: Apache-2.0
import {useAuth, type User} from '@/context/auth-provider';
import {PostImpersonateUserResponseSchema} from '@faims3/data-model';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {config} from '@/constants';

function errorMessageFromUserJsonBody(
  json: unknown,
  fallbackStatusText: string
): string {
  if (
    json &&
    typeof json === 'object' &&
    json !== null &&
    'error' in json &&
    typeof (json as {error?: {message?: unknown}}).error?.message === 'string'
  ) {
    return (json as {error: {message: string}}).error.message;
  }
  return fallbackStatusText;
}

/**
 * POST /api/users/:targetUserId/disable — soft-disable account (retains data).
 */
export const postDisableUserAccount = async ({
  user,
  targetUserId,
}: {
  user: User;
  targetUserId: string;
}) => {
  const response = await fetch(
    `${config.apiUrl}/api/users/${encodeURIComponent(targetUserId)}/disable`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${user.token}`,
      },
    }
  );
  if (response.ok) {
    return;
  }
  const json: unknown = await response.json().catch(() => undefined);
  throw new Error(errorMessageFromUserJsonBody(json, response.statusText));
};

/**
 * POST /api/users/:targetUserId/enable — restore sign-in for a disabled account.
 */
export const postEnableUserAccount = async ({
  user,
  targetUserId,
}: {
  user: User;
  targetUserId: string;
}) => {
  const response = await fetch(
    `${config.apiUrl}/api/users/${encodeURIComponent(targetUserId)}/enable`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${user.token}`,
      },
    }
  );
  if (response.ok) {
    return;
  }
  const json: unknown = await response.json().catch(() => undefined);
  throw new Error(errorMessageFromUserJsonBody(json, response.statusText));
};

/**
 * POST /api/users/:targetUserId/impersonate — obtain an impersonation token
 * pair authenticating as the target user.
 */
export const postImpersonateUser = async ({
  user,
  targetUserId,
}: {
  user: User;
  targetUserId: string;
}) => {
  const response = await fetch(
    `${config.apiUrl}/api/users/${encodeURIComponent(targetUserId)}/impersonate`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${user.token}`,
        'X-FAIMS-Auth-Mode': 'cookie',
      },
    }
  );
  if (!response.ok) {
    const json: unknown = await response.json().catch(() => undefined);
    throw new Error(errorMessageFromUserJsonBody(json, response.statusText));
  }
  return PostImpersonateUserResponseSchema.parse(await response.json());
};

/**
 * Mutation which starts impersonating the given user: fetches the impersonation
 * token pair and swaps the active session (stashing the admin session so it can
 * be restored).
 */
export function useImpersonateUser() {
  const {user, startImpersonation} = useAuth();

  return useMutation({
    mutationFn: async ({targetUserId}: {targetUserId: string}) => {
      if (!user) {
        throw new Error('Not authenticated');
      }
      const {accessToken} = await postImpersonateUser({
        user,
        targetUserId,
      });
      const {status, message} = await startImpersonation(accessToken);
      if (status !== 'success') {
        throw new Error(message || 'Failed to start impersonation');
      }
    },
  });
}

export function useDisableUserAccount() {
  const queryClient = useQueryClient();
  const {user} = useAuth();

  return useMutation({
    mutationFn: async ({targetUserId}: {targetUserId: string}) => {
      if (!user) {
        throw new Error('Not authenticated');
      }
      await postDisableUserAccount({user, targetUserId});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({queryKey: ['users']});
      queryClient.invalidateQueries({queryKey: ['teamusers']});
    },
  });
}

export function useEnableUserAccount() {
  const queryClient = useQueryClient();
  const {user} = useAuth();

  return useMutation({
    mutationFn: async ({targetUserId}: {targetUserId: string}) => {
      if (!user) {
        throw new Error('Not authenticated');
      }
      await postEnableUserAccount({user, targetUserId});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({queryKey: ['users']});
      queryClient.invalidateQueries({queryKey: ['teamusers']});
    },
  });
}
