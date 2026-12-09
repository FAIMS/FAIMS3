// SPDX-License-Identifier: Apache-2.0
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-nocheck
import {convertToCouchDBString} from '../utils';

/**
 * exports the design document to be used for the auth database.
 */
export const viewsDocument = {
  _id: '_design/viewsDocument',
  views: {
    // REFRESH TOKENS
    // ==============

    // All refresh tokens by _id
    refreshTokens: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'refresh';
        const ID_PREFIX = 'refresh_';

        // Check that document type is defined and that the type is refresh and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0
        ) {
          // Emit the whole refresh object indexed by the _id
          emit(doc._id, doc);
        }
      }),
    },
    // Refresh tokens for a specific user (by user id)
    refreshTokensByUserId: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'refresh';
        const ID_PREFIX = 'refresh_';

        // Check that document type is defined and that the type is refresh and
        // the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.userId
        ) {
          // Emit the record by userId
          emit(doc.userId, doc);
        }
      }),
    },
    // Refresh tokens by token
    refreshTokensByToken: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'refresh';
        const ID_PREFIX = 'refresh_';

        // Check that document type is defined and that the type is refresh and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.token
        ) {
          // Emit the record by its current token and, after a cookie-mode
          // rotation, by the previous value so the grace window can find it.
          emit(doc.token, doc);
          if (doc.previousToken) {
            emit(doc.previousToken, doc);
          }
        }
      }),
    },

    // All refresh tokens by hash of exchange token
    refreshTokensByExchangeTokenHash: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'refresh';
        const ID_PREFIX = 'refresh_';

        // Check that document type is defined and that the type is refresh and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.exchangeTokenHash &&
          !doc.exchangeTokenUsed
        ) {
          // Emit the whole refresh object indexed by the hash of the exchange
          // token
          emit(doc.exchangeTokenHash, doc);
        }
      }),
    },

    // EMAIL RESETS
    // ==============

    // All email resets by _id
    emailCodes: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'emailcode';
        const ID_PREFIX = 'emailcode_';

        // Check that document type is defined and that the type is refresh and
        // the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0
        ) {
          // Emit the whole refresh object indexed by the _id
          emit(doc._id, doc);
        }
      }),
    },
    // Refresh tokens for a specific user (by user id)
    emailCodesByUserId: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'emailcode';
        const ID_PREFIX = 'emailcode_';

        // Check that document type is defined and that the type is refresh and
        // the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.userId
        ) {
          // Emit the record by userId
          emit(doc.userId, doc);
        }
      }),
    },
    // Refresh tokens by token
    emailCodesByCode: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'emailcode';
        const ID_PREFIX = 'emailcode_';

        // Check that document type is defined and that the type is refresh and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.code
        ) {
          // Emit the record by token
          emit(doc.code, doc);
        }
      }),
    },

    // VERIFICATION CHALLENGES
    // =======================

    // All verification challenges by _id
    verificationChallenges: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'verification';
        const ID_PREFIX = 'verification_';

        // Check that document type is defined and that the type is verification and
        // the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0
        ) {
          // Emit the whole verification challenge object indexed by the _id
          emit(doc._id, doc);
        }
      }),
    },
    // Verification challenges for a specific user (by user id)
    verificationChallengesByUserId: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'verification';
        const ID_PREFIX = 'verification_';

        // Check that document type is defined and that the type is verification and
        // the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.userId
        ) {
          // Emit the record by userId
          emit(doc.userId, doc);
        }
      }),
    },
    // Verification challenges by code
    verificationChallengesByCode: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'verification';
        const ID_PREFIX = 'verification_';

        // Check that document type is defined and that the type is verification and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.code
        ) {
          // Emit the record by code
          emit(doc.code, doc);
        }
      }),
    },
    // Verification challenges by email
    verificationChallengesByEmail: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'verification';
        const ID_PREFIX = 'verification_';

        // Check that document type is defined and that the type is verification and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.email
        ) {
          // Emit the record by email
          emit(doc.email, doc);
        }
      }),
    },

    // LONG LIVED TOKENS
    // =================

    // All long lived tokens by _id
    longLivedTokens: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'longlived';
        const ID_PREFIX = 'longlived_';

        // Check that document type is defined and that the type is longlived and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0
        ) {
          // Emit the whole long lived token object indexed by the _id
          emit(doc._id, doc);
        }
      }),
    },
    // Long lived tokens for a specific user (by user id)
    longLivedTokensByUserId: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'longlived';
        const ID_PREFIX = 'longlived_';

        // Check that document type is defined and that the type is longlived and
        // the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.userId
        ) {
          // Emit the record by userId
          emit(doc.userId, doc);
        }
      }),
    },
    // Long lived tokens by token hash
    longLivedTokensByTokenHash: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'longlived';
        const ID_PREFIX = 'longlived_';

        // Check that document type is defined and that the type is longlived and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.tokenHash
        ) {
          // Emit the record by tokenHash
          emit(doc.tokenHash, doc);
        }
      }),
    },

    // Token list rows for GET /api/long-lived-tokens?all=true, keyed
    // `[updatedTimestampMs, _id]`. The value omits `tokenHash`.
    longLivedTokensListing: {
      map: convertToCouchDBString(doc => {
        if (
          !doc ||
          doc.documentType !== 'longlived' ||
          doc._id.indexOf('longlived_') !== 0
        ) {
          return;
        }
        var row = {...doc};
        delete row.tokenHash;
        var updatedMs = doc.updatedTimestampMs;
        if (!(updatedMs > 0)) {
          updatedMs = doc.createdTimestampMs;
        }
        if (!(updatedMs > 0)) {
          updatedMs = 0;
        }
        emit([updatedMs, doc._id], row);
      }),
    },
    // One user's token list rows, keyed `[userId, updatedTimestampMs, _id]`.
    longLivedTokensListingByUser: {
      map: convertToCouchDBString(doc => {
        if (
          !doc ||
          doc.documentType !== 'longlived' ||
          doc._id.indexOf('longlived_') !== 0 ||
          !doc.userId
        ) {
          return;
        }
        var row = {...doc};
        delete row.tokenHash;
        var updatedMs = doc.updatedTimestampMs;
        if (!(updatedMs > 0)) {
          updatedMs = doc.createdTimestampMs;
        }
        if (!(updatedMs > 0)) {
          updatedMs = 0;
        }
        emit([doc.userId, updatedMs, doc._id], row);
      }),
    },

    // DOWNLOAD GRANTS
    // ===============

    // All download grants by _id
    downloadGrants: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'downloadgrant';
        const ID_PREFIX = 'downloadgrant_';

        // Check that document type is defined and that the type is
        // downloadgrant and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0
        ) {
          // Emit the whole grant object indexed by the _id
          emit(doc._id, doc);
        }
      }),
    },
    // Download grants for a specific user (by user id)
    downloadGrantsByUserId: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'downloadgrant';
        const ID_PREFIX = 'downloadgrant_';

        // Check that document type is defined and that the type is
        // downloadgrant and the prefix is correct
        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0 &&
          doc.userId
        ) {
          // Emit the record by userId
          emit(doc.userId, doc);
        }
      }),
    },

    // LOGIN LOCKOUTS
    // ==============

    // All login lockout counters by _id (TTL sweeper)
    loginLockouts: {
      map: convertToCouchDBString(doc => {
        const DOCUMENT_TYPE = 'loginlockout';
        const ID_PREFIX = 'loginlockout_';

        if (
          doc.documentType &&
          doc.documentType === DOCUMENT_TYPE &&
          doc._id.indexOf(ID_PREFIX) === 0
        ) {
          emit(doc._id, doc);
        }
      }),
    },
  },
};

/** `db.query` name for the `longLivedTokensListing` view. */
export const LONG_LIVED_TOKENS_LISTING = 'viewsDocument/longLivedTokensListing';
/** `db.query` name for the `longLivedTokensListingByUser` view. */
export const LONG_LIVED_TOKENS_LISTING_BY_USER =
  'viewsDocument/longLivedTokensListingByUser';

/**
 * Listing view and key prefix for one long-lived-token page; spread into
 * `queryListingPage`. The rest of each key is the
 * `[updatedTimestampMs, tokenId]` cursor. Omit `userId` for every user's
 * tokens.
 */
export function longLivedTokenListingViewAndPrefix({
  userId,
}: {
  userId?: string;
}): {view: string; prefix: unknown[]} {
  return userId
    ? {view: LONG_LIVED_TOKENS_LISTING_BY_USER, prefix: [userId]}
    : {view: LONG_LIVED_TOKENS_LISTING, prefix: []};
}

export const permissionDocument = {
  _id: '_design/permissionDocument',
  validate_doc_update: convertToCouchDBString((newDoc, oldDoc, userCtx) => {
    const ADMIN_ROLE = '_admin';
    // Reject update if user does not have an _admin role
    if (userCtx.roles.indexOf(ADMIN_ROLE) < 0) {
      throw {
        unauthorized: `Access denied for ${userCtx.roles}. Only the Fieldmark server may interact with the Authorisation database.`,
      };
    }
  }),
};
