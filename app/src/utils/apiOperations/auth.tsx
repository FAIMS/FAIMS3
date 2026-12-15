// SPDX-License-Identifier: Apache-2.0
import {
  PostDbTokensInput,
  PostDbTokensResponse,
  PostRefreshTokenInput,
  PostRefreshTokenResponse,
} from '@faims3/data-model';
import FetchManager from './client';

/**
 * Performs a token refresh using the /api/auth/refresh endpoint.
 * @param listingId The listing to make a refresh for
 * @param username The username to authenticate as
 * @param input The input which includes the refresh token
 * @returns The updated Mode 1 Application Token
 */
export const requestTokenRefresh = async (
  listingId: string,
  username: string,
  input: PostRefreshTokenInput
): Promise<PostRefreshTokenResponse> => {
  return await FetchManager.post<PostRefreshTokenResponse>(
    listingId,
    username,
    '/api/auth/refresh',
    input
  );
};

/**
 * Mints Mode 2 per-DB scoped CouchDB tokens in a single batch call.
 *
 * Partial success: returns `{ tokens, denied }`, where `denied` maps individual
 * project IDs to `'forbidden' | 'not_found' | 'archived'` without failing the
 * rest of the batch.
 */
export const requestDbTokens = async (
  serverId: string,
  username: string,
  input: PostDbTokensInput
): Promise<PostDbTokensResponse> => {
  return await FetchManager.post<PostDbTokensResponse>(
    serverId,
    username,
    '/api/auth/db-tokens',
    input
  );
};
