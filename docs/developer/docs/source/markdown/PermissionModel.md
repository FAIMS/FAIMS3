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

### Two-Mode Token Architecture & Authorization

FAIMS3 uses a two-mode JWT architecture so JWT sizes stay constant (~600 bytes) regardless of how many surveys, teams, or templates a user can access:

1. **Mode 1 — Application Tokens (`typ: "faims-app+jwt"`, `aud: "faims:api"`)**:
   - Identity-only tokens carrying `sub`, `iss`, `aud`, `server`, `iat`, `exp`, and optional `impersonatingUserId`.
   - Carry **no** roles, no `_couchdb.roles`, and no profile fields.
   - Validated by Conductor API (`typ: "faims-app+jwt"`, `aud: "faims:api"`); rejected by CouchDB (`required_claims = exp, typ` enforces `typ: "JWT"`, and Mode 1 tokens also omit `_couchdb.roles`).
   - Used for all Conductor HTTP API requests. Conductor evaluates permissions lazily in O(1) at request time from the user document and the target resource's ownership/team metadata (`userCanDoAsync`, `effectiveRolesForProject`, `effectiveRolesForTemplate`, `effectiveRolesForTeam`, `effectiveRolesForMapAsset`).

2. **Mode 2 — Per-DB Scoped CouchDB Tokens (`typ: "JWT"`, `aud: "faims:couchdb"`)**:
   - Short-lived (default 5 minutes, configured via `DB_TOKEN_EXPIRY_MINUTES`) per-survey tokens minted in batch by `POST /api/auth/db-tokens` (`{ projectIds: string[] }`, up to 100 per call).
   - Carry only the target survey's `_couchdb.roles` (e.g. `["<projectId>||PROJECT_CONTRIBUTOR"]`). For `GENERAL_ADMIN`, Conductor emits `["<projectId>||PROJECT_ADMIN"]` rather than a wildcard global role, so a leaked DB token grants access only to that single survey database.
   - Rejected by Conductor API endpoints (which require `typ: "faims-app+jwt"` and `aud: "faims:api"`).
   - Held strictly in memory in the field app (`DbTokenService`) and attached dynamically via PouchDB's `fetch` option without restarting active replications.

### UI Permission Gating

- `GET /api/users/current` returns `globalRoles` and coarse `capabilities` (`canCreateProjectInAnyTeam`, `canCreateTemplateInAnyTeam`, `canUploadMapLayerInAnyTeam`, `canUpdateSomeProject`) for top-level navigation and button gating.
- Resource endpoints (projects, templates, teams, map layers) attach `effectiveRoles: Role[]` computed for the calling user.
- Team pickers query `GET /api/teams?action=<Action>` so the server filters teams by action rather than relying on client-side role enumeration.
- In the field app (`@faims3/app`), `profile` (`GET /api/users/current`) and per-survey `effectiveRoles` are persisted in Redux so offline UI gating works without network access.

Map-layer (`MAP_ASSET`) roles are also evaluated lazily at request time via `effectiveRolesForMapAsset` and never encoded in JWTs.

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

The `app` code also provides a custom hook `useIsAuthorisedTo` which checks global roles from the persisted user profile or per-survey `effectiveRoles`:

```typescript
// Check global permission
const canCreateProject = useIsAuthorisedTo({action: Action.CREATE_PROJECT});

// Check per-survey permission (offline-safe via persisted effectiveRoles)
const canAddRecords = useIsAuthorisedTo({
  action: Action.CREATE_PROJECT_RECORD,
  effectiveRoles: project.effectiveRoles,
});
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

### Resource Permission Evaluation

```typescript
// Check whether effectiveRoles returned by the API authorize an action
const canEdit = resourceCanDo({
  effectiveRoles: project.effectiveRoles,
  action: Action.UPDATE_PROJECT_DETAILS,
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
