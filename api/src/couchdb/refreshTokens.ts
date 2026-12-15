// SPDX-License-Identifier: Apache-2.0
/**
 * Refresh Token Management Module
 *
 * This module provides functionality for managing refresh tokens in the Auth
 * CouchDB. It includes methods for creating, validating, and retrieving refresh
 * tokens, as well as utility functions for token expiration.
 */

import {
  AUTH_RECORD_ID_PREFIXES,
  ExistingPeopleDBDocument,
  GetRefreshTokenIndex,
  isPeopleUserAccountDisabled,
  RefreshRecordExistingDocument,
  RefreshRecordFields,
  safeWriteDocument,
} from '@faims3/data-model';
import {getAuthDB} from '.';
import {config} from '../buildconfig';
import {InternalSystemError, ItemNotFoundException} from '../exceptions';
import {expiryMsFromNow} from '../time';
import {generateVerificationCode, hashChallengeCode} from '../utils';
import {getCouchUserFromEmailOrUserId} from './users';

// Expiry time in hours
const TOKEN_EXPIRY_MS = config.refreshTokenExpiryMinutes * 60 * 1000;
// 5 minutes
const EXCHANGE_EXPIRY_MS = 60 * 1000 * 5;

/**
 * Creates a new refresh token for a given user.
 * @param userId The ID of the user for whom the token is being created.
 * @returns A Promise that resolves to the newly created AuthRecord.
 */
export const createNewRefreshToken = async ({
  userId,
  refreshExpiryMs = TOKEN_EXPIRY_MS,
  exchangeExpiryMs = EXCHANGE_EXPIRY_MS,
  impersonatingUserId,
}: {
  userId: string;
  refreshExpiryMs?: number;
  exchangeExpiryMs?: number;
  impersonatingUserId?: string;
}): Promise<{
  refresh: RefreshRecordExistingDocument;
  exchangeToken: string;
}> => {
  const authDB = getAuthDB();

  // Generate a new UUID for the token
  const token = crypto.randomUUID();
  const dbId = AUTH_RECORD_ID_PREFIXES.refresh + crypto.randomUUID();

  // Set expiry to configured duration
  const refreshExpiry = expiryMsFromNow(refreshExpiryMs);
  const exchangeExpiry = expiryMsFromNow(exchangeExpiryMs);

  // Create the exchange token
  const code = generateVerificationCode();
  const hash = hashChallengeCode(code);
  const newRefreshToken: RefreshRecordFields = {
    documentType: 'refresh',
    userId,
    expiryTimestampMs: refreshExpiry,
    token,
    enabled: true,
    // this is the HASH of the exchange token (to be looked up later)
    exchangeTokenHash: hash,
    exchangeTokenUsed: false,
    exchangeTokenExpiryTimestampMs: exchangeExpiry,
    ...(impersonatingUserId ? {impersonatingUserId} : {}),
  };

  // Create a new document in the database
  const response = await authDB.put({_id: dbId, ...newRefreshToken});

  // Fetch the created document to return the full AuthRecord
  return {
    refresh: await authDB.get<RefreshRecordExistingDocument>(response.id),
    exchangeToken: code,
  };
};

/**
 * Takes the raw exchange token, hashes it, searches for a refresh token, then
 * returns it. Invalidates the exchange in the DB.
 * @param exchangeToken - raw exchange token (provided to user for one time use)
 * @param userId - the user ID to check for match, if available
 */
export const consumeExchangeTokenForRefreshToken = async ({
  exchangeToken,
  userId,
}: {
  exchangeToken: string;
  userId?: string;
}): Promise<{
  valid: boolean;
  validationError?: string;
  refreshDocument?: RefreshRecordExistingDocument;
  user?: ExistingPeopleDBDocument;
}> => {
  const exchangeTokenHash = hashChallengeCode(exchangeToken);
  try {
    const tokenDocs = await getTokensByExchangeTokenHash({
      exchangeTokenHash,
    });

    if (tokenDocs.length === 0) {
      return {
        valid: false,
        validationError:
          'The exchange token does not refer to a valid refresh token',
      };
    }

    if (tokenDocs.length > 1) {
      return {
        valid: false,
        validationError:
          'The exchange token refers to multiple refresh tokens. Unsure how to proceed.',
      };
    }

    const tokenDoc = tokenDocs[0];

    // Check if the token belongs to the correct user (If a user ID is supplied for validation)
    if (userId && tokenDoc.userId !== userId) {
      return {
        valid: false,
        validationError: 'Token does not belong to the user specified.',
      };
    }

    // Check if the token is enabled
    if (!tokenDoc.enabled) {
      return {valid: false, validationError: 'Token is not enabled.'};
    }

    // Check if the exchangeToken has expired (this is more likely as it has a
    // short duration)
    if (tokenDoc.exchangeTokenExpiryTimestampMs < Date.now()) {
      return {valid: false, validationError: 'Exchange token has expired'};
    }

    // Check if the refresh token has expired
    if (tokenDoc.expiryTimestampMs < Date.now()) {
      return {valid: false, validationError: 'Token has expired'};
    }

    // Get the user by the user ID
    const user =
      (await getCouchUserFromEmailOrUserId(tokenDoc.userId)) ?? undefined;

    if (!user) {
      return {
        valid: false,
        validationError:
          'While token appears valid, could not find associated user.',
      };
    }

    if (isPeopleUserAccountDisabled(user)) {
      return {
        valid: false,
        validationError: 'User account is disabled.',
      };
    }

    // consume the exchange token
    tokenDoc.exchangeTokenUsed = true;
    await getAuthDB().put(tokenDoc);

    return {valid: true, user, refreshDocument: tokenDoc};
  } catch (error) {
    console.error(
      'Unhandled error validating refresh token. Token hash: ',
      exchangeTokenHash,
      ' Error: ',
      error,
      console.trace()
    );
    return {valid: false, validationError: 'Internal server error'};
  }
};

/**
 * Validates a refresh token for a given user. Also fetches the user from the DB.
 * @param refreshToken The refresh token to validate.
 * @param userId The ID of the user associated with the token.
 * @returns A Promise that resolves to an object indicating validity and any validation errors.
 */
export const validateRefreshToken = async (
  refreshToken: string,
  userId?: string
): Promise<{
  valid: boolean;
  user?: ExistingPeopleDBDocument;
  validationError?: string;
  impersonatingUserId?: string;
}> => {
  try {
    const tokenDoc = await getTokenByToken(refreshToken);

    if (!tokenDoc) {
      return {
        valid: false,
        validationError: 'Document was not present for specified token.',
      };
    }

    // Check if the token belongs to the correct user (If a user ID is supplied for validation)
    if (userId && tokenDoc.userId !== userId) {
      return {
        valid: false,
        validationError: 'Token does not belong to the user specified.',
      };
    }

    // Check if the token is enabled
    if (!tokenDoc.enabled) {
      return {valid: false, validationError: 'Token is not enabled.'};
    }

    // Check if the token has expired
    if (tokenDoc.expiryTimestampMs < Date.now()) {
      return {valid: false, validationError: 'Token has expired'};
    }

    // Get the user by the user ID
    const user =
      (await getCouchUserFromEmailOrUserId(tokenDoc.userId)) ?? undefined;

    if (!user) {
      return {
        valid: false,
        validationError:
          'While token appears valid, could not find associated user.',
      };
    }

    if (isPeopleUserAccountDisabled(user)) {
      return {
        valid: false,
        validationError: 'User account is disabled.',
      };
    }

    return {
      valid: true,
      user,
      impersonatingUserId: tokenDoc.impersonatingUserId,
    };
  } catch (error) {
    console.error(
      'Unhandled error validating refresh token. Token: ',
      refreshToken,
      ' Error: ',
      error,
      console.trace()
    );
    return {valid: false, validationError: 'Internal server error'};
  }
};

/**
 * Retrieves all refresh tokens for a given user.
 * @param userId The ID of the user whose tokens are being retrieved.
 * @returns A Promise that resolves to an array of AuthRecords.
 */
export const getTokensByUserId = async (
  userId: string
): Promise<RefreshRecordExistingDocument[]> => {
  const authDB = getAuthDB();

  const result = await authDB.query<RefreshRecordExistingDocument>(
    'viewsDocument/refreshTokensByUserId',
    {
      key: userId,
      include_docs: true,
    }
  );

  return result.rows
    .filter(r => !!r.doc)
    .map(row => row.doc! as RefreshRecordExistingDocument);
};

/**
 * Retrieves all refresh tokens for a given user.
 * @param userId The ID of the user whose tokens are being retrieved.
 * @returns A Promise that resolves to an array of AuthRecords.
 */
export const getTokensByExchangeTokenHash = async ({
  exchangeTokenHash,
}: {
  exchangeTokenHash: string;
}): Promise<RefreshRecordExistingDocument[]> => {
  const authDB = getAuthDB();

  const result = await authDB.query<RefreshRecordExistingDocument>(
    'viewsDocument/refreshTokensByExchangeTokenHash',
    {
      key: exchangeTokenHash,
      include_docs: true,
    }
  );

  return result.rows
    .filter(r => !!r.doc)
    .map(row => row.doc! as RefreshRecordExistingDocument);
};

/**
 * Invalidates an existing token by setting enabled = false
 * @param token The token value to invalidate
 * @returns A Promise that resolves to the AuthRecord associated with the invalidated token.
 */
export const invalidateToken = async (
  token: string
): Promise<RefreshRecordExistingDocument | null> => {
  const authDB = getAuthDB();

  const result = await authDB.query<RefreshRecordExistingDocument>(
    'viewsDocument/refreshTokensByToken',
    {
      key: token,
      include_docs: true,
    }
  );

  const filtered = result.rows.filter(r => !!r.doc).map(row => row.doc!);

  if (filtered.length === 0) {
    throw new ItemNotFoundException('Could not find the specified token.');
  }

  if (filtered.length > 1) {
    throw new InternalSystemError(
      'Duplicate items sharing a token. Cannot invalidate this refresh token.'
    );
  }

  const existingTokenDoc = filtered[0];

  // Update the valid property
  existingTokenDoc.enabled = false;

  // put back with enabled as false
  try {
    await safeWriteDocument({db: authDB, data: existingTokenDoc});
  } catch (e) {
    throw new InternalSystemError(
      'Failed to update existing auth DB refresh token record during invalidation. Error: ' +
        e
    );
  }

  return existingTokenDoc;
};

/**
 * Maximum length of a refresh token value accepted for DB view lookup.
 * Issued tokens are UUIDs (36 chars); capping rejects oversized cookie or body
 * values before they reach CouchDB view queries (avoiding 414s and wasted I/O).
 */
export const MAX_REFRESH_TOKEN_LENGTH = 128;

const getTokenByField = async (
  token: string,
  field: 'token' | 'previousToken',
  duplicateErrorMessage: string
): Promise<RefreshRecordExistingDocument | null> => {
  if (!token || token.length > MAX_REFRESH_TOKEN_LENGTH) {
    return null;
  }

  const authDB = getAuthDB();

  const result = await authDB.query<RefreshRecordExistingDocument>(
    'viewsDocument/refreshTokensByToken',
    {
      key: token,
      include_docs: true,
    }
  );

  const filtered = result.rows
    .filter(r => !!r.doc && r.doc[field] === token)
    .map(row => row.doc!);

  if (filtered.length === 0) {
    return null;
  }

  if (filtered.length > 1) {
    throw new InternalSystemError(duplicateErrorMessage);
  }

  return filtered[0];
};

/**
 * Retrieves a refresh token document by its token value.
 * @param token The token value to search for.
 * @returns A Promise that resolves to the AuthRecord associated with the token.
 */
export const getTokenByToken = async (
  token: string
): Promise<RefreshRecordExistingDocument | null> =>
  getTokenByField(
    token,
    'token',
    'Duplicate items sharing a token. Cannot validate this refresh token.'
  );

/** How long a rotated-out refresh token may still mint an access token. */
export const REFRESH_ROTATION_GRACE_MS = 30_000;

/**
 * Look up a refresh record by the value it held before the latest rotation.
 * The current-token lookup ignores these rows.
 */
export const getTokenByPreviousToken = async (
  token: string
): Promise<RefreshRecordExistingDocument | null> =>
  getTokenByField(
    token,
    'previousToken',
    'Duplicate items sharing a previous token. Cannot validate this refresh token.'
  );

const resolveMatchingTokenDoc = (
  token: string,
  docs: RefreshRecordExistingDocument[]
): RefreshRecordExistingDocument | null => {
  const uniqueById = new Map<string, RefreshRecordExistingDocument>();
  for (const doc of docs) {
    uniqueById.set(doc._id, doc);
  }
  const uniqueDocs = [...uniqueById.values()];

  const currentMatches = uniqueDocs.filter(doc => doc.token === token);
  if (currentMatches.length > 1) {
    throw new InternalSystemError(
      'Duplicate items sharing a token. Cannot validate this refresh token.'
    );
  }
  if (currentMatches.length === 1) {
    return currentMatches[0];
  }

  const previousMatches = uniqueDocs.filter(doc => doc.previousToken === token);
  if (previousMatches.length > 1) {
    throw new InternalSystemError(
      'Duplicate items sharing a previous token. Cannot validate this refresh token.'
    );
  }
  return previousMatches[0] ?? null;
};

/**
 * Look up a refresh record by either its current `token` or its rotated
 * `previousToken` in a single CouchDB view query (`refreshTokensByToken` emits
 * both keys). Prefers a current-token match over a previous-token match.
 */
export const getTokenByCurrentOrPreviousToken = async (
  token: string
): Promise<RefreshRecordExistingDocument | null> => {
  if (!token || token.length > MAX_REFRESH_TOKEN_LENGTH) {
    return null;
  }

  const authDB = getAuthDB();
  const result = await authDB.query<RefreshRecordExistingDocument>(
    'viewsDocument/refreshTokensByToken',
    {
      key: token,
      include_docs: true,
    }
  );

  const docs = result.rows.filter(r => !!r.doc).map(row => row.doc!);
  return resolveMatchingTokenDoc(token, docs);
};

/**
 * Batch-resolve multiple refresh token values (current or previous) in a single
 * multi-key CouchDB view query. Returns a map of matched presented token to its
 * refresh record.
 */
export const getTokensByCurrentOrPreviousTokens = async (
  tokens: string[]
): Promise<Map<string, RefreshRecordExistingDocument>> => {
  const uniqueTokens = [
    ...new Set(
      tokens.filter(
        token => token.length > 0 && token.length <= MAX_REFRESH_TOKEN_LENGTH
      )
    ),
  ];
  const matched = new Map<string, RefreshRecordExistingDocument>();
  if (uniqueTokens.length === 0) {
    return matched;
  }

  const authDB = getAuthDB();
  const result = await authDB.query<RefreshRecordExistingDocument>(
    'viewsDocument/refreshTokensByToken',
    {
      keys: uniqueTokens,
      include_docs: true,
    }
  );

  const docsByKey = new Map<string, RefreshRecordExistingDocument[]>();
  for (const row of result.rows) {
    if (!row.doc || typeof row.key !== 'string') {
      continue;
    }
    const list = docsByKey.get(row.key) ?? [];
    list.push(row.doc);
    docsByKey.set(row.key, list);
  }

  for (const token of uniqueTokens) {
    const docs = docsByKey.get(token);
    if (!docs) {
      continue;
    }
    const resolved = resolveMatchingTokenDoc(token, docs);
    if (resolved) {
      matched.set(token, resolved);
    }
  }

  return matched;
};

export type CookieRefreshOutcome =
  | {outcome: 'rotated'; doc: RefreshRecordExistingDocument}
  | {outcome: 'grace'; doc: RefreshRecordExistingDocument}
  | {outcome: 'theft'}
  | {outcome: 'conflict'; reason: string}
  | {outcome: 'invalid'; reason: string};

/**
 * Cookie-mode refresh. Rotates the current token, honours a 30s grace window
 * for a just-rotated value, and disables the record when that value is reused
 * later. Legacy body refresh does not call this.
 */
export const consumeRefreshTokenForCookieMode = async (
  presentedToken: string,
  initialRecord?: RefreshRecordExistingDocument
): Promise<CookieRefreshOutcome> => {
  const authDB = getAuthDB();
  const current =
    initialRecord ?? (await getTokenByCurrentOrPreviousToken(presentedToken));
  if (!current) {
    return {
      outcome: 'invalid',
      reason: 'Document was not present for specified token.',
    };
  }

  let record: RefreshRecordExistingDocument = current;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!record.enabled) {
      return {outcome: 'invalid', reason: 'Token is not enabled.'};
    }
    if (record.expiryTimestampMs < Date.now()) {
      return {outcome: 'invalid', reason: 'Token has expired'};
    }

    if (record.token === presentedToken) {
      const updated: RefreshRecordExistingDocument = {
        ...record,
        token: crypto.randomUUID(),
        previousToken: record.token,
        previousTokenRotatedAtMs: Date.now(),
      };
      const written = await safeWriteDocument({
        db: authDB,
        data: updated,
        writeOnClash: false,
      });
      if (written) {
        return {outcome: 'rotated', doc: {...updated, _rev: written.rev}};
      }
      record = await authDB.get<RefreshRecordExistingDocument>(record._id);
      continue;
    }

    if (record.previousToken === presentedToken) {
      const rotatedAt = record.previousTokenRotatedAtMs ?? 0;
      if (Date.now() - rotatedAt <= REFRESH_ROTATION_GRACE_MS) {
        return {outcome: 'grace', doc: record};
      }
      record.enabled = false;
      await safeWriteDocument({db: authDB, data: record});
      return {outcome: 'theft'};
    }

    return {
      outcome: 'invalid',
      reason: 'Document was not present for specified token.',
    };
  }

  return {outcome: 'conflict', reason: 'Token refresh conflicted.'};
};

/**
 * Retrieves a refresh token document by its document ID.
 * @param tokenId The document ID of the token.
 * @returns A Promise that resolves to the RefreshRecord associated with the token ID.
 */
export const getTokenByTokenId = async (
  tokenId: string
): Promise<RefreshRecordExistingDocument> => {
  const authDB = getAuthDB();

  // Directly fetch the document by its ID
  return await authDB.get<RefreshRecordExistingDocument>(tokenId);
};

/**
 * Retrieves all refresh tokens in the database.
 * @returns A Promise that resolves to an array of all RefreshRecord.
 */
export const getAllTokens = async (): Promise<
  RefreshRecordExistingDocument[]
> => {
  const authDB = getAuthDB();

  const result = await authDB.query<RefreshRecordExistingDocument>(
    'viewsDocument/refreshTokens',
    {
      include_docs: true,
    }
  );

  return result.rows.map(row => row.doc as RefreshRecordExistingDocument);
};

/**
 * Deletes a refresh token based on the specified index and identifier.
 *
 * @param index The index to use for finding the token ('id' or 'token').
 * @param identifier The value to search for using the specified index.
 * @returns A Promise that resolves when the token is successfully deleted.
 * @throws Error if the token is not found or if there's an issue with deletion.
 */
export const deleteRefreshToken = async (
  index: GetRefreshTokenIndex,
  identifier: string
): Promise<void> => {
  const authDB = getAuthDB();
  let tokenDoc: RefreshRecordExistingDocument | null = null;

  // Find the token document based on the specified index
  if (index === 'id') {
    try {
      tokenDoc = await getTokenByTokenId(identifier);
    } catch (error) {
      if ((error as any).status === 404) {
        throw new Error(`Refresh token with ID ${identifier} not found.`);
      }
      throw error;
    }
  } else if (index === 'token') {
    tokenDoc = await getTokenByToken(identifier);
    if (!tokenDoc) {
      throw new Error(`Refresh token with token ${identifier} not found.`);
    }
  } else {
    throw new Error(`Invalid index type: ${index}`);
  }

  // If we've reached this point, we have a valid tokenDoc
  try {
    await authDB.remove(tokenDoc);
  } catch (error) {
    throw new Error(
      `Failed to delete refresh token: ${(error as Error).message}`
    );
  }
};
