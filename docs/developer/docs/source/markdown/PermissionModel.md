# Permissions Model Documentation

## Overview

This permissions system is built around Resources, Actions, and Roles. It provides a flexible way to manage user access across different parts of the application.

- **Resources**: Represent entities in the system (Projects, Templates, Teams, Map layers, Users, System)
- **Actions**: Operations that can be performed on resources
- **Roles**: Collections of actions that can be assigned to users

There are two types of roles:

- **Global Roles**: Apply system-wide (General User, General Admin, General Creator)
- **Resource-Specific Roles**: Apply only to specific resources (Project Guest, Project Contributor, etc.)

## Core Concepts

### Resources and Actions

Each resource has a set of associated actions. Actions can be:

- **Resource-specific**: Require a specific resource ID (e.g., `READ_PROJECT_METADATA`)
- **Non-resource-specific**: Apply to all resources of a type (e.g., `LIST_PROJECTS`)

### Role Inheritance

Roles can inherit actions from other roles. For example, `PROJECT_CONTRIBUTOR` inherits all actions from `PROJECT_GUEST`.

### Token-Based Authorization

Authorization is managed through tokens that encode:

- Global roles
- Resource-specific roles with resource IDs
- `_couchdb.roles` which is a flattened representation of a) global roles e.g. `GENERAL_ADMIN` b) resource specific roles applied globally as granted from global roles e.g. `PROJECT_ADMIN` c) resource specific roles e.g. `survey123||PROJECT_GUEST`

CouchDB uses these roles in the `validate_doc_update` design document function and `member` array of the security document to enforce permissions.

Map-layer (`MAP_ASSET`) roles are **not** written into the JWT or `_couchdb.roles`. The map-assets database is API-only; Conductor always has database access, so team proxy and `createdBy` ownership are applied at request time (`isAuthorizedForMapAsset`) instead of exploding every layer id into the token.

### Sync enforcement (couch-auth-proxy)

CouchDB `_security` membership alone cannot enforce per-document reads (e.g.
guest = own records only). Membership still means “may talk to this DB”; the
public sync URL (`COUCHDB_PUBLIC_URL`) points at
[`couch-auth-proxy`](https://github.com/PeterBaker0/couch-auth-proxy), which
answers “which docs?”.

**FAIMS owns policy; the proxy owns the sync filter and ACL-field protocol.**
Role/action lists stay in `@faims3/data-model`. `couch-auth-proxy` v2.1+ is
configured with `ACL_FIELD_ID_CREATOR=created_by` and
`ACL_FIELD_ID_INHERIT=record_id` so it reads FAIMS's existing fields directly;
FAIMS patches project `dbacl` and enforces field integrity via
`_design/faims_acl_shape`, while the proxy image owns `_design/acl`
map/validate_doc_update. Full architecture:
[SyncAccessControl](Authorisation/SyncAccessControl.md).

| Grant                          | Source                                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Own record graph               | Doc `created_by` (`ACL_FIELD_ID_CREATOR`) on `rec-*`; children inherit via `record_id` (`ACL_FIELD_ID_INHERIT`)                               |
| Read/edit/delete all           | `_design/acl` `dbacl` from `necessaryActionToCouchRoleList` (`*_ALL_*`) — FAIMS patches; proxy owns map/validate_doc_update                   |
| Write my/all on `created_by`   | `_design/permissions` `validate_doc_update`                                                                                                   |
| Require `created_by` on create | Proxy `_design/acl` validate_doc_update when `ACL_REQUIRE_CREATOR=true`                                                                       |
| ACL field integrity & shape    | `_design/faims_acl_shape` — requires/locks `created_by` & `record_id`, forbids `record_id` on records, forbids explicit `acl:r*` grant arrays |

Conductor keeps `COUCHDB_INTERNAL_URL` (admin, bypasses the proxy). API
`canReadRecord` and app `shouldDisplayRecord` remain defense-in-depth / UX.

- **Architecture / ownership:** [SyncAccessControl](Authorisation/SyncAccessControl.md)
- **Deployment & operations:** [CouchAuthProxyDeployment](Authorisation/CouchAuthProxyDeployment.md)

## Usage Examples

### Checking User Permissions

```typescript
// Check if a user can perform an action on a specific resource
const canEdit = userCanDo({
  user,
  action: Action.EDIT_PROJECT_DETAILS,
  resourceId: 'project-123',
});

// Check if a user has a specific role for a resource
const isAdmin = userHasResourceRole({
  user,
  resourceRole: Role.PROJECT_ADMIN,
  resourceId: 'project-123',
});
```

The `app` code also provides a custom hook `useIsAuthorisedTo` which can be used to check the active user's right to perform a specific action:

```typescript
// Check user has the right role
const canCreateProject = useIsAuthorisedTo({action: Action.CREATE_PROJECT});
```

### Managing User Roles

```typescript
// Add a resource-specific role to a user
addResourceRole({
  user,
  role: Role.PROJECT_CONTRIBUTOR,
  resourceId: 'project-123',
});

// Remove a global role from a user
removeGlobalRole({
  user,
  role: Role.GENERAL_CREATOR,
});
```

### Token Authorization

```typescript
// Check if a token authorizes an action
const isAuthorized = isTokenAuthorized({
  token,
  action: Action.UPDATE_PROJECT_DETAILS,
  resourceId: 'project-123',
});
```

## Developer Guide

### Adding a New Resource

1. Add the resource to the `Resource` enum:

```typescript
export enum Resource {
  // Existing resources
  PROJECT = 'PROJECT',
  // New resource
  ORGANIZATION = 'ORGANIZATION',
}
```

2. Create actions for the new resource in the `Action` enum.
3. Add action details in the `actionDetails` record.
4. Determine which roles should grant this action in the `roleActions` map.

### Adding a New Action

1. Add the action to the `Action` enum in the appropriate section:

```typescript
export enum Action {
  // PROJECT ACTIONS
  // ...

  // New action
  ARCHIVE_PROJECT = 'ARCHIVE_PROJECT',
}
```

2. Add action details to the `actionDetails` record:

```typescript
[Action.ARCHIVE_PROJECT]: {
  name: 'Archive Project',
  description: 'Move a project to archived status',
  resourceSpecific: true,
  resource: Resource.PROJECT
}
```

3. Assign the action to appropriate roles in the `roleActions` mapping.
4. If CouchDB does not need to enforce the new resource (API-only data), set `encodeInToken: false` on its resource-specific roles and authorize with a request-time helper instead of `getRelevantUserAssociations`.

### Adding a New Role

1. Add the role to the `Role` enum:

```typescript
export enum Role {
  // Existing roles
  // ...

  // New role
  PROJECT_REVIEWER = 'PROJECT_REVIEWER',
}
```

2. Add role details to the `roleDetails` record:

```typescript
[Role.PROJECT_REVIEWER]: {
  name: 'Project Reviewer',
  description: 'Can review but not modify project data',
  scope: RoleScope.RESOURCE_SPECIFIC,
  resource: Resource.PROJECT
}
```

3. Define which actions the role grants in the `roleActions` mapping:

```typescript
[Role.PROJECT_REVIEWER]: {
  actions: [
    Action.READ_PROJECT_METADATA,
    Action.READ_ALL_PROJECT_RECORDS
  ],
  inheritedRoles: [Role.PROJECT_GUEST]
}
```

### Changing Role Actions

Modify the `roleActions` mapping to adjust which actions are granted by a role:

```typescript
[Role.PROJECT_CONTRIBUTOR]: {
  actions: [
    // Existing actions
    Action.READ_ALL_PROJECT_RECORDS,
    // New action
    Action.EXPORT_PROJECT_DATA
  ],
  inheritedRoles: [Role.PROJECT_GUEST]
}
```

## Best Practices

1. Use role inheritance to maintain a clean hierarchy.
2. Create resource-specific roles for granular control where necessary.
3. Always check actions (`userCanDo`) over roles when authorizing operations. This means that we can centrally update the permission model in the `data-model` rather than having to synchronise enforcement against multiple clients.
4. When adding new features, define the required actions first, then update roles.
