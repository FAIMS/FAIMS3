// SPDX-License-Identifier: Apache-2.0

/*
 * Record-level authorization helpers for the CRUD API.
 * Mirrors CouchDB validate_doc_update and app shouldDisplayRecord logic.
 */

import {
  effectiveRolesForProject,
  rolesCanDeleteProjectRecord,
  rolesCanEditProjectRecord,
  rolesCanReadProjectRecord,
} from '@faims3/data-model';

/**
 * Returns true if the user can read the record.
 * "My" record {@code created_by === user_id} requires READ_MY_PROJECT_RECORDS;
 * others require READ_ALL_PROJECT_RECORDS.
 */
export function canReadRecord({
  user,
  projectId,
  ownedByTeamId,
  createdBy,
}: {
  user: globalThis.Express.User;
  projectId: string;
  ownedByTeamId?: string;
  createdBy: string;
}): boolean {
  const effectiveRoles = effectiveRolesForProject({
    user,
    projectId,
    ownedByTeamId,
  });
  return rolesCanReadProjectRecord({
    effectiveRoles,
    recordCreatedBy: createdBy,
    actingUserId: user.user_id,
  });
}

/**
 * Returns true if the user can edit the record.
 * "My" record requires EDIT_MY_PROJECT_RECORDS; others require EDIT_ALL_PROJECT_RECORDS.
 */
export function canEditRecord({
  user,
  projectId,
  ownedByTeamId,
  createdBy,
}: {
  user: globalThis.Express.User;
  projectId: string;
  ownedByTeamId?: string;
  createdBy: string;
}): boolean {
  const effectiveRoles = effectiveRolesForProject({
    user,
    projectId,
    ownedByTeamId,
  });
  return rolesCanEditProjectRecord({
    effectiveRoles,
    recordCreatedBy: createdBy,
    actingUserId: user.user_id,
  });
}

/**
 * Returns true if the user can delete the record.
 * "My" record requires DELETE_MY_PROJECT_RECORDS; others require DELETE_ALL_PROJECT_RECORDS.
 */
export function canDeleteRecord({
  user,
  projectId,
  ownedByTeamId,
  createdBy,
}: {
  user: globalThis.Express.User;
  projectId: string;
  ownedByTeamId?: string;
  createdBy: string;
}): boolean {
  const effectiveRoles = effectiveRolesForProject({
    user,
    projectId,
    ownedByTeamId,
  });
  return rolesCanDeleteProjectRecord({
    effectiveRoles,
    recordCreatedBy: createdBy,
    actingUserId: user.user_id,
  });
}
