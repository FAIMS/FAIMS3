// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: invites.ts
 * Description:
 *   Provide an interface for manipulating invites to the system
 */

import {
  DEFAULT_INVITE_EXPIRY_MS,
  ExistingInvitesDBDocument,
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH,
  inviteListingViewAndPrefix,
  InvitesDBDocument,
  InvitesDBFields,
  DEFAULT_QUICK_SHARE_LIFETIME_MS,
  isInviteExpiryWithinMax,
  ListingPage,
  MAX_INVITE_EXPIRY_DAYS,
  PeopleDBDocument,
  QUICK_SHARE_KIND,
  QUICK_SHARE_NAME,
  QUICK_SHARES_BY_PROJECT_AND_USER_INDEX,
  QUICK_SHARES_INDEX,
  queryListingPage,
  Resource,
  Role,
  RoleScope,
  addGlobalRole,
  addProjectRole,
  addTeamRole,
  safeWriteDocument,
  writeNewDocument,
  type InviteKind,
} from '@faims3/data-model';
import {customAlphabet} from 'nanoid';
import {getInvitesDB} from '.';
import {config} from '../buildconfig';
import * as Exceptions from '../exceptions';
import {assertTeamNotArchived} from './teams';

/** Cryptographically strong invite-code body generator (nanoid). */
const generateInviteCodeBody = customAlphabet(
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH
);

/**
 * Resolve create-time expiry: default 5 days; reject lifetimes beyond the max.
 * Past timestamps are allowed so tests can create already-expired invites.
 */
function resolveInviteExpiry(expiry: number | undefined): number {
  const now = Date.now();
  const resolved = expiry ?? now + DEFAULT_INVITE_EXPIRY_MS;
  if (!isInviteExpiryWithinMax(resolved, now)) {
    throw new Exceptions.ValidationException(
      `Invite expiry must be at most ${MAX_INVITE_EXPIRY_DAYS} days from now`
    );
  }
  return resolved;
}

/**
 * Create an invite for a resource and role if one doesn't already exist.
 * If it already exists, return the existing invite.
 *
 * @param {Object} params - The parameters for creating the invite
 * @param {Resource.TEAM | Resource.PROJECT} params.resourceType - Type of resource (team or project)
 * @param {string} params.resourceId - ID of the resource
 * @param {Role} params.role - Role to grant
 * @param {string} params.name - Name/purpose of the invite
 * @param {string} params.createdBy - User ID of the creator
 * @param {number} [params.expiry] - Timestamp when invite expires, passed through {@link resolveInviteExpiry}
 * @param {number} [params.absoluteExpiry] - Precomputed expiry stored as given. Quick Share sets this after its own lifetime check so control-centre invites still use {@link resolveInviteExpiry}.
 * @param {number} [params.usesOriginal] - Maximum number of times invite can be used (infinite if undefined)
 * @param {InviteKind} [params.kind] - Set for a field-app Quick Share invite
 * @returns {Promise<ExistingInvitesDBDocument>} The invite document
 */
export async function createResourceInvite({
  resourceType,
  resourceId,
  role,
  name,
  createdBy,
  expiry,
  absoluteExpiry,
  usesOriginal,
  kind,
}: {
  resourceType: Resource.TEAM | Resource.PROJECT;
  resourceId: string;
  role: Role;
  name: string;
  createdBy: string;
  expiry?: number;
  absoluteExpiry?: number;
  usesOriginal?: number;
  kind?: InviteKind;
}): Promise<ExistingInvitesDBDocument> {
  const invite: InvitesDBFields = {
    resourceType,
    resourceId,
    inviteType: RoleScope.RESOURCE_SPECIFIC,
    role,
    name,
    kind,
    createdBy,
    createdAt: Date.now(),
    expiry: absoluteExpiry ?? resolveInviteExpiry(expiry),
    usesOriginal,
    usesConsumed: 0,
    uses: [],
  };
  return await writeNewInvite(invite);
}

/**
 * Create a one-hour survey invite from the field app.
 * The document is a normal invite (so scanning and redemption are unchanged)
 * with `kind: 'quick-share'` so creation and each use can be told apart.
 * Uses are unlimited until expiry; every redemption is appended to `uses`.
 */
export async function createQuickShareInvite({
  resourceId,
  role,
  createdBy,
}: {
  resourceId: string;
  role: Role;
  createdBy: string;
}): Promise<ExistingInvitesDBDocument & {kind: typeof QUICK_SHARE_KIND}> {
  const saved = await createResourceInvite({
    resourceType: Resource.PROJECT,
    resourceId,
    role,
    name: QUICK_SHARE_NAME,
    createdBy,
    absoluteExpiry: Date.now() + DEFAULT_QUICK_SHARE_LIFETIME_MS,
    kind: QUICK_SHARE_KIND,
  });
  return {...saved, kind: QUICK_SHARE_KIND};
}

/**
 * Create an invite for a resource and role if one doesn't already exist.
 * If it already exists, return the existing invite.
 *
 * @param {Object} params - The parameters for creating the invite
 * @param {Role} params.role - Role to grant
 * @param {string} params.name - Name/purpose of the invite
 * @param {string} params.createdBy - User ID of the creator
 * @param {number} [params.expiry] - Timestamp when invite expires
 * @param {number} [params.usesOriginal] - Maximum number of times invite can be used (infinite if undefined)
 * @returns {Promise<ExistingInvitesDBDocument>} The invite document
 */
export async function createGlobalInvite({
  role,
  name,
  createdBy,
  expiry,
  usesOriginal,
}: {
  role: Role;
  name: string;
  createdBy: string;
  expiry?: number;
  usesOriginal?: number;
}): Promise<ExistingInvitesDBDocument> {
  // Create a new invite
  const invite: InvitesDBFields = {
    inviteType: RoleScope.GLOBAL,
    role,
    name,
    createdBy,
    createdAt: Date.now(),
    expiry: resolveInviteExpiry(expiry),
    usesOriginal,
    usesConsumed: 0,
    uses: [],
  };
  return await writeNewInvite(invite);
}

/**
 * Generate a unique invite document ID: `{inviteCodePrefix}-{nanoid}`.
 * Links/QR codes encode this ID; typing the code is an advanced fallback.
 * Uniqueness is enforced by {@link writeNewInvite} collision retries.
 */
function generateInviteId(): string {
  return `${config.inviteCodePrefix}-${generateInviteCodeBody()}`;
}

/**
 * Store an invite, ensuring that the identifier is unique.
 * Will retry with new IDs if a collision occurs.
 *
 * @param {InvitesDBFields} invite - The invite data to store
 * @returns {Promise<ExistingInvitesDBDocument>} The saved invite document
 * @throws {Error} If maximum retry count is reached
 */
export async function writeNewInvite(
  invite: InvitesDBFields
): Promise<ExistingInvitesDBDocument> {
  // Get the invites DB
  const inviteDb = getInvitesDB();

  // Prevent infinite loops if something else is going on
  const maxCount = 5;
  let count = 0;

  // Build our document with ID
  const doc: InvitesDBDocument = {...invite, _id: generateInviteId()};

  // Try to write with unique ID, retry if collision occurs
  while (count < maxCount) {
    const res = await writeNewDocument({db: inviteDb, data: doc});
    if (res.wrote) {
      return {...doc, _rev: res._rev};
    } else {
      count = count + 1;
      doc._id = generateInviteId();
    }
  }

  throw new Error(
    'Reached the maximum number of retries at generating unique invites! Consider a more durable/unique ID generation function or clear out the invites database. Cannot safely proceed.'
  );
}

/**
 * Delete an invite from the database.
 *
 * @param {Object} params - The parameters for deleting the invite
 * @param {ExistingInvitesDBDocument} params.invite - The invite document to delete
 * @returns {Promise<ExistingInvitesDBDocument>} The deleted invite document
 * @throws {Error} If the invite cannot be found
 */
export async function deleteInvite({
  invite,
}: {
  invite: ExistingInvitesDBDocument;
}): Promise<ExistingInvitesDBDocument> {
  const inviteDb = getInvitesDB();
  // Get the invite from the db to ensure we have the most recent revision
  const fetched = await getInvite({inviteId: invite._id});
  if (fetched) {
    await inviteDb.remove({
      ...fetched,
    });
    return fetched;
  } else {
    throw Error('Unable to find invite in database to delete');
  }
}

/**
 * Retrieve an invite by its ID.
 *
 * @param {Object} params - The parameters for retrieving the invite
 * @param {string} params.inviteId - The ID of the invite to retrieve
 * @returns {Promise<ExistingInvitesDBDocument | null>} The invite document if found, null otherwise
 */
export async function getInvite({
  inviteId,
}: {
  inviteId: string;
}): Promise<ExistingInvitesDBDocument | null> {
  const inviteDb = getInvitesDB();
  try {
    return await inviteDb.get(inviteId);
  } catch {
    // Invite not found
    return null;
  }
}

/**
 * Record usage of an invite by a user and update the user's roles accordingly.
 *
 * Also checks for validity (though you should do this prior to calling this
 * function)
 *
 * NOTE: DOES NOT save the user - that is the responsibility of the caller - so as to
 * enable efficiently managing this save point/transaction.  User object is updated
 * in place but is not saved.
 *
 * @param {Object} params - The parameters for recording invite usage
 * @param {ExistingInvitesDBDocument} params.invite - The invite document
 * @param {PeopleDBDocument} params.user - The user using the invite, object is updated in place with the new role but not saved
 * @returns {Promise<ExistingInvitesDBDocument>} The updated invite document
 * @throws {Error} If the invite has expired or exceeded usage limits
 */
export async function consumeInvite({
  invite,
  user,
}: {
  invite: ExistingInvitesDBDocument;
  user: PeopleDBDocument;
}): Promise<ExistingInvitesDBDocument> {
  const now = Date.now();

  const {isValid, reason} = isInviteValid({invite});
  if (!isValid) {
    throw new Error(
      'This invite is invalid, reason: ' + (reason ?? 'Unspecified.')
    );
  }

  if (invite.resourceId && invite.resourceType === Resource.TEAM) {
    await assertTeamNotArchived(invite.resourceId);
  }

  // Update the invite with the new usage
  const updatedInvite: ExistingInvitesDBDocument = {
    ...invite,
    usesConsumed: invite.usesConsumed + 1,
    uses: [
      ...invite.uses,
      {
        userId: user._id,
        usedAt: now,
      },
    ],
  };

  // Save the updated invite
  const inviteDb = getInvitesDB();
  const result = await safeWriteDocument({
    db: inviteDb,
    data: updatedInvite,
  });

  // Now grant the associated role
  if (invite.inviteType === RoleScope.GLOBAL) {
    addGlobalRole({user, role: invite.role});
  } else if (invite.resourceId && invite.resourceType === Resource.TEAM) {
    addTeamRole({user, role: invite.role, teamId: invite.resourceId});
  } else if (invite.resourceId && invite.resourceType === Resource.PROJECT) {
    addProjectRole({user, role: invite.role, projectId: invite.resourceId});
  } else {
    throw new Exceptions.InternalSystemError(
      'No invite target for resource type: ' + invite.resourceType
    );
  }

  return {
    ...updatedInvite,
    // This will be defined when writeOnClash = true (as default)
    _rev: result!.rev,
  };
}

/**
 * One page of valid invites (not expired, uses remaining), newest
 * `createdAt` first: a team's or survey's invites when `resource` is set
 * (Quick Shares included), otherwise global invites. Paging, the exclusive
 * JSON `[createdAtMs, inviteId]` cursor and the scan cap come from the shared
 * `queryListingPage`; invalid invites are skipped while filling the page.
 */
export async function getInvitesPage({
  resource,
  limit,
  startKey,
}: {
  resource?: {
    resourceType: Resource.TEAM | Resource.PROJECT;
    resourceId: string;
  };
  limit: number;
  startKey?: string;
}): Promise<ListingPage<ExistingInvitesDBDocument>> {
  const inviteDb = getInvitesDB();
  if (!inviteDb) {
    throw Error('Unable to connect to invites database');
  }
  return queryListingPage<ExistingInvitesDBDocument>({
    query: (view, options) =>
      inviteDb.query<ExistingInvitesDBDocument>(view, options),
    ...inviteListingViewAndPrefix(resource),
    limit,
    startKey,
    include: invite => isInviteValid({invite}).isValid,
  });
}

/**
 * pouchdb-find (and CouchDB Mango) default `limit` to 25. Callers that need
 * every match must page; a short page means there are no further documents.
 * Unbounded: only the delete-all helpers use this. HTTP lists use
 * {@link getInvitesPage}.
 */
const INVITE_FIND_PAGE_SIZE = 200;

async function findEveryInvite(
  selector: PouchDB.Find.Selector
): Promise<ExistingInvitesDBDocument[]> {
  const inviteDb = getInvitesDB();
  if (!inviteDb) {
    throw Error('Unable to connect to invites database');
  }
  const docs: ExistingInvitesDBDocument[] = [];
  let skip = 0;
  for (;;) {
    const result = await inviteDb.find({
      selector,
      limit: INVITE_FIND_PAGE_SIZE,
      skip,
    });
    docs.push(...(result.docs as ExistingInvitesDBDocument[]));
    if (result.docs.length < INVITE_FIND_PAGE_SIZE) {
      return docs;
    }
    skip += result.docs.length;
  }
}

async function queryInviteIndex(
  index: string,
  options: {key: string | [string, string]}
): Promise<ExistingInvitesDBDocument[]> {
  const inviteDb = getInvitesDB();
  if (!inviteDb) {
    throw Error('Unable to connect to invites database');
  }
  const result = await inviteDb.query(index, {
    include_docs: true,
    ...options,
  });
  return result.rows
    .filter(row => row.doc && !row.id.startsWith('_'))
    .map(row => row.doc as ExistingInvitesDBDocument);
}

/**
 * Every Quick Share invite for a survey.
 * Uses the `quickShares` view (keyed by survey id).
 */
export async function getQuickSharesForProject(
  projectId: string
): Promise<ExistingInvitesDBDocument[]> {
  return queryInviteIndex(QUICK_SHARES_INDEX, {key: projectId});
}

/**
 * Quick Share invites created by one user for one survey.
 * Uses the `quickSharesByProjectAndUser` view. Key is `[projectId, userId]`.
 */
export async function getQuickSharesForProjectAndUser({
  projectId,
  userId,
}: {
  projectId: string;
  userId: string;
}): Promise<ExistingInvitesDBDocument[]> {
  return queryInviteIndex(QUICK_SHARES_BY_PROJECT_AND_USER_INDEX, {
    key: [projectId, userId],
  });
}

/**
 * Every project invite, with Quick Shares taken from the `quickShares` view
 * so a paged find of the other invites cannot drop them. Unbounded: used to
 * delete all of a survey's invites.
 */
export async function getProjectInvites(
  projectId: string
): Promise<ExistingInvitesDBDocument[]> {
  const [invites, quickShares] = await Promise.all([
    getInvitesForResource({
      resourceType: Resource.PROJECT,
      resourceId: projectId,
    }),
    getQuickSharesForProject(projectId),
  ]);
  const quickShareIds = new Set(quickShares.map(invite => invite._id));
  return [
    ...invites.filter(invite => !quickShareIds.has(invite._id)),
    ...quickShares,
  ];
}

/**
 * Get all invites for a specific resource.
 *
 * @param {Object} params - The parameters for retrieving invites
 * @param {Resource.TEAM | Resource.PROJECT} params.resourceType - Type of resource
 * @param {string} params.resourceId - ID of the resource
 * @returns {Promise<ExistingInvitesDBDocument[]>} Array of invite documents
 * @throws {Error} If unable to connect to the invites database
 */
export async function getInvitesForResource({
  resourceType,
  resourceId,
}: {
  resourceType: Resource.TEAM | Resource.PROJECT;
  resourceId: string;
}): Promise<ExistingInvitesDBDocument[]> {
  return findEveryInvite({
    resourceType: {$eq: resourceType},
    resourceId: {$eq: resourceId},
  });
}

async function deleteInvites(
  invites: ExistingInvitesDBDocument[]
): Promise<void> {
  for (const invite of invites) {
    await deleteInvite({invite});
  }
}

/**
 * Deletes every invite document targeting a project (survey).
 */
export async function deleteAllInvitesForProject(
  projectId: string
): Promise<void> {
  await deleteInvites(await getProjectInvites(projectId));
}

/**
 * Deletes every invite document targeting a team. Run when a team is
 * permanently deleted so leftover codes cannot be redeemed against a missing
 * team document.
 */
export async function deleteAllInvitesForTeam(teamId: string): Promise<void> {
  await deleteInvites(
    await getInvitesForResource({
      resourceType: Resource.TEAM,
      resourceId: teamId,
    })
  );
}

/**
 * Check if an invite is valid (not expired and not exceeded usage limits).
 *
 * @param {Object} params - The parameters for checking invite validity
 * @param {ExistingInvitesDBDocument} params.invite - The invite document to check
 * @returns {Object} Object containing validity status and reason if invalid
 */
export function isInviteValid({invite}: {invite: ExistingInvitesDBDocument}): {
  isValid: boolean;
  reason?: string;
} {
  const now = Date.now();

  if (invite.expiry < now) {
    return {
      isValid: false,
      reason: 'Invite has expired',
    };
  }

  if (
    invite.usesOriginal !== undefined &&
    invite.usesConsumed >= invite.usesOriginal
  ) {
    return {
      isValid: false,
      reason: 'Invite has been used the maximum number of times',
    };
  }

  return {
    isValid: true,
  };
}
