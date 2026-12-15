// SPDX-License-Identifier: Apache-2.0

import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
PouchDB.plugin(require('pouchdb-adapter-memory'));
PouchDB.plugin(PouchDBFind);

import {
  Action,
  addProjectRole,
  addTeamRole,
  APP_TOKEN_AUDIENCE,
  APP_TOKEN_TYPE,
  DB_TOKEN_AUDIENCE,
  encodeClaim,
  MAX_DB_TOKENS_PER_REQUEST,
  ProjectStatus,
  removeProjectRole,
  Role,
} from '@faims3/data-model';
import {decodeJwt, decodeProtectedHeader} from 'jose';
import request from 'supertest';
import {beforeEach, describe, expect, it} from 'vitest';
import {
  generateAppJwtFromUser,
  generateDbJwtForProject,
} from '../src/auth/keySigning/create';
import {validateToken} from '../src/auth/keySigning/read';
import {keyService} from '../src/buildconfig';
import {
  applyNotebookLifecycleStatus,
  createNotebook,
  getProjectById,
} from '../src/couchdb/notebooks';
import {createTeamDocument} from '../src/couchdb/teams';
import {
  createUser,
  getCouchUserFromEmailOrUserId,
  saveCouchUser,
} from '../src/couchdb/users';
import {app} from '../src/expressSetup';
import {EMPTY_UI_SPECIFICATION} from './sampleNotebook';
import {adminToken, beforeApiTests, requestAuthAndType} from './utils';

describe('two-mode JWT architecture', () => {
  beforeEach(beforeApiTests);

  it('keeps Mode 1 App Token size O(1) even with 1,000 project grants', async () => {
    const signingKey = await keyService.getSigningKey();
    const [dbUser] = await createUser({
      username: 'power-user',
      name: 'Power User',
    });
    expect(dbUser).not.toBeNull();
    for (let i = 0; i < 1000; i++) {
      addProjectRole({
        user: dbUser!,
        projectId: `survey-with-a-very-long-uuid-like-identifier-${i}`,
        role: Role.PROJECT_CONTRIBUTOR,
      });
    }
    await saveCouchUser(dbUser!);

    const [zeroUser] = await createUser({
      username: 'zero-user',
      name: 'Zero User',
    });
    await saveCouchUser(zeroUser!);
    const zeroToken = await generateAppJwtFromUser({
      user: zeroUser!,
      signingKey,
    });

    const token = await generateAppJwtFromUser({
      user: dbUser!,
      signingKey,
    });

    // Constant-size identity-only JWT (O(1) regardless of 1,000 grants)
    expect(token.length).toBeLessThan(700);
    expect(Math.abs(token.length - zeroToken.length)).toBeLessThan(20);
    expect(decodeProtectedHeader(token).typ).toBe(APP_TOKEN_TYPE);
    const payload = decodeJwt(token);
    expect(payload.aud).toBe(APP_TOKEN_AUDIENCE);
    expect(payload['_couchdb.roles']).toBeUndefined();
    expect(payload.resourceRoles).toBeUndefined();
    expect(payload.globalRoles).toBeUndefined();
  });

  it('rejects Mode 2 DB tokens at Conductor API endpoints (token confusion)', async () => {
    const signingKey = await keyService.getSigningKey();
    const adminUser = await getCouchUserFromEmailOrUserId('admin');
    expect(adminUser).not.toBeNull();

    const projectId = await createNotebook({
      projectName: 'DB Token Target',
      uiSpecification: EMPTY_UI_SPECIFICATION,
      description: '',
      createdBy: 'admin',
    });
    expect(projectId).toBeDefined();

    const {token: dbToken} = await generateDbJwtForProject({
      user: adminUser!,
      projectId: projectId!,
      signingKey,
    });

    expect(decodeJwt(dbToken).aud).toBe(DB_TOKEN_AUDIENCE);
    expect(await validateToken(dbToken)).toBeUndefined();

    await request(app)
      .get('/api/users/current')
      .set('Authorization', `Bearer ${dbToken}`)
      .expect(401);

    await request(app)
      .post('/api/auth/db-tokens')
      .set('Authorization', `Bearer ${dbToken}`)
      .send({projectIds: [projectId]})
      .expect(401);
  });

  it('mints scoped DB tokens in batch with partial tokens/denied and least privilege for GENERAL_ADMIN', async () => {
    const team = await createTeamDocument({
      name: 'Field Team',
      description: '',
      createdBy: 'admin',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const teamSurveyId = (await createNotebook({
      projectName: 'Team Survey',
      uiSpecification: EMPTY_UI_SPECIFICATION,
      description: '',
      teamId: team._id,
      createdBy: 'admin',
    }))!;
    const directSurveyId = (await createNotebook({
      projectName: 'Direct Survey',
      uiSpecification: EMPTY_UI_SPECIFICATION,
      description: '',
      createdBy: 'admin',
    }))!;
    const archivedSurveyId = (await createNotebook({
      projectName: 'Archived Survey',
      uiSpecification: EMPTY_UI_SPECIFICATION,
      description: '',
      teamId: team._id,
      createdBy: 'admin',
    }))!;
    const privateSurveyId = (await createNotebook({
      projectName: 'Private Survey',
      uiSpecification: EMPTY_UI_SPECIFICATION,
      description: '',
      createdBy: 'admin',
    }))!;
    const privateArchivedSurveyId = (await createNotebook({
      projectName: 'Private Archived Survey',
      uiSpecification: EMPTY_UI_SPECIFICATION,
      description: '',
      createdBy: 'admin',
    }))!;

    // Archive both archived surveys
    await applyNotebookLifecycleStatus(
      await getProjectById(archivedSurveyId),
      ProjectStatus.CLOSED
    );
    await applyNotebookLifecycleStatus(
      await getProjectById(archivedSurveyId),
      ProjectStatus.ARCHIVED
    );
    await applyNotebookLifecycleStatus(
      await getProjectById(privateArchivedSurveyId),
      ProjectStatus.CLOSED
    );
    await applyNotebookLifecycleStatus(
      await getProjectById(privateArchivedSurveyId),
      ProjectStatus.ARCHIVED
    );

    const [fieldUser] = await createUser({
      username: 'field-user',
      name: 'Field User',
    });
    addTeamRole({user: fieldUser!, teamId: team._id, role: Role.TEAM_MEMBER});
    addProjectRole({
      user: fieldUser!,
      projectId: directSurveyId,
      role: Role.PROJECT_GUEST,
    });
    await saveCouchUser(fieldUser!);

    const signingKey = await keyService.getSigningKey();
    const fieldAppToken = await generateAppJwtFromUser({
      user: fieldUser!,
      signingKey,
    });

    const res = await requestAuthAndType(
      request(app)
        .post('/api/auth/db-tokens')
        .send({
          projectIds: [
            teamSurveyId,
            directSurveyId,
            archivedSurveyId,
            privateSurveyId,
            privateArchivedSurveyId,
            'does-not-exist',
          ],
        }),
      fieldAppToken
    ).expect(200);

    expect(Object.keys(res.body.tokens).sort()).toEqual(
      [directSurveyId, teamSurveyId].sort()
    );
    expect(res.body.denied).toEqual({
      [archivedSurveyId]: 'archived',
      [privateSurveyId]: 'forbidden',
      // Unauthorized user gets 'forbidden', never leaking 'archived' status
      [privateArchivedSurveyId]: 'forbidden',
      'does-not-exist': 'not_found',
    });

    // Verify teamSurvey DB token has scoped PROJECT_CONTRIBUTOR
    const teamDbPayload = decodeJwt(res.body.tokens[teamSurveyId].token);
    expect(teamDbPayload.aud).toBe(DB_TOKEN_AUDIENCE);
    expect(teamDbPayload['_couchdb.roles']).toEqual([
      encodeClaim({resourceId: teamSurveyId, claim: Role.PROJECT_CONTRIBUTOR}),
    ]);
    expect(res.body.tokens[teamSurveyId].effectiveRoles).toContain(
      Role.PROJECT_CONTRIBUTOR
    );

    // Verify Super User DB token downgrades GENERAL_ADMIN -> <projectId>||PROJECT_ADMIN
    const adminRes = await requestAuthAndType(
      request(app)
        .post('/api/auth/db-tokens')
        .send({projectIds: [privateSurveyId]}),
      adminToken
    ).expect(200);
    const adminDbPayload = decodeJwt(
      adminRes.body.tokens[privateSurveyId].token
    );
    expect(adminDbPayload['_couchdb.roles']).toEqual([
      encodeClaim({resourceId: privateSurveyId, claim: Role.PROJECT_ADMIN}),
    ]);
    expect(adminDbPayload['_couchdb.roles']).not.toContain(Role.GENERAL_ADMIN);
  });

  it('enforces immediate revocation on existing Mode 1 App Tokens', async () => {
    const projectId = (await createNotebook({
      projectName: 'Revocable Survey',
      uiSpecification: EMPTY_UI_SPECIFICATION,
      description: '',
      createdBy: 'admin',
    }))!;

    const [user] = await createUser({
      username: 'revoked-user',
      name: 'Revoked User',
    });
    addProjectRole({
      user: user!,
      projectId,
      role: Role.PROJECT_CONTRIBUTOR,
    });
    await saveCouchUser(user!);

    const signingKey = await keyService.getSigningKey();
    const appToken = await generateAppJwtFromUser({user: user!, signingKey});

    // Initially allowed on both notebook read and DB token minting
    const okGet = await requestAuthAndType(
      request(app).get(`/api/notebooks/${projectId}`),
      appToken
    ).expect(200);
    expect(okGet.body.effectiveRoles).toContain(Role.PROJECT_CONTRIBUTOR);

    // Revoke role in CouchDB without changing the bearer token
    const freshUser = (await getCouchUserFromEmailOrUserId('revoked-user'))!;
    removeProjectRole({
      user: freshUser,
      projectId,
      role: Role.PROJECT_CONTRIBUTOR,
    });
    await saveCouchUser(freshUser);

    // Same unexpired App Token is immediately denied
    await requestAuthAndType(
      request(app).get(`/api/notebooks/${projectId}`),
      appToken
    ).expect(401);

    const dbRes = await requestAuthAndType(
      request(app)
        .post('/api/auth/db-tokens')
        .send({projectIds: [projectId]}),
      appToken
    ).expect(200);
    expect(dbRes.body.tokens).toEqual({});
    expect(dbRes.body.denied[projectId]).toBe('forbidden');
  });

  it('enforces POST /api/auth/db-tokens input validation limits', async () => {
    await requestAuthAndType(
      request(app).post('/api/auth/db-tokens').send({projectIds: []}),
      adminToken
    ).expect(400);

    const tooMany = Array.from(
      {length: MAX_DB_TOKENS_PER_REQUEST + 1},
      (_, i) => `proj-${i}`
    );
    await requestAuthAndType(
      request(app).post('/api/auth/db-tokens').send({projectIds: tooMany}),
      adminToken
    ).expect(400);
  });

  it('returns globalRoles + capabilities on GET /api/users/current and supports GET /api/teams?action=', async () => {
    const teamA = await createTeamDocument({
      name: 'Team A',
      description: '',
      createdBy: 'admin',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const teamB = await createTeamDocument({
      name: 'Team B',
      description: '',
      createdBy: 'admin',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const [user] = await createUser({
      username: 'multi-role-user',
      name: 'Multi Role User',
    });
    addTeamRole({user: user!, teamId: teamA._id, role: Role.TEAM_MEMBER});
    addTeamRole({user: user!, teamId: teamB._id, role: Role.TEAM_MANAGER});
    await saveCouchUser(user!);

    const signingKey = await keyService.getSigningKey();
    const appToken = await generateAppJwtFromUser({user: user!, signingKey});

    const currentRes = await requestAuthAndType(
      request(app).get('/api/users/current'),
      appToken
    ).expect(200);
    expect(currentRes.body.globalRoles).toEqual([Role.GENERAL_USER]);
    expect(currentRes.body.capabilities).toEqual({
      canCreateProjectInAnyTeam: true,
      canCreateTemplateInAnyTeam: true,
      canUploadMapLayerInAnyTeam: true,
      canUpdateSomeProject: true,
    });

    // Unfiltered teams list returns both teams with effectiveRoles
    const allTeams = await requestAuthAndType(
      request(app).get('/api/teams'),
      appToken
    ).expect(200);
    expect(allTeams.body.teams).toHaveLength(2);
    const byId = Object.fromEntries(
      allTeams.body.teams.map((t: any) => [t._id, t])
    );
    expect(byId[teamA._id].effectiveRoles).toEqual([Role.TEAM_MEMBER]);
    expect(byId[teamB._id].effectiveRoles).toEqual([Role.TEAM_MANAGER]);

    // Filtered by CREATE_PROJECT_IN_TEAM returns only Team B
    const creatableTeams = await requestAuthAndType(
      request(app).get(`/api/teams?action=${Action.CREATE_PROJECT_IN_TEAM}`),
      appToken
    ).expect(200);
    expect(creatableTeams.body.teams.map((t: any) => t._id)).toEqual([
      teamB._id,
    ]);

    // Rejects non-team action
    await requestAuthAndType(
      request(app).get(`/api/teams?action=${Action.DELETE_PROJECT}`),
      appToken
    ).expect(400);
  });
});
