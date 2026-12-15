/**
 * Lightweight authenticated API helpers for e2e setup/teardown.
 * Prefer UI flows when they are the workflow under test; use these to obtain
 * invite codes / reset URLs without relying on email delivery.
 */
import {browser} from '@wdio/globals';
import {getConductorUrl, getWebUrl} from './env.ts';

/** Seed template id for the Red team (see api seedTestDataset). */
export const SEED_RED_TEMPLATE_ID = 'template_seed_red';

export type WebAuthSession = {
  token: string;
  refreshToken?: string;
};

export type InviteSummary = {
  inviteId: string;
  registerUrl: string;
};

type TeamSummary = {_id: string; name: string};

/**
 * Mint an access token from Control Centre's HttpOnly refresh cookie via
 * `POST /api/auth/refresh` in cookie mode. Call after a successful
 * `loginWeb` / `loginWebPersona`.
 */
async function refreshWebCookieAccessToken(): Promise<string> {
  const api = getConductorUrl().replace(/\/$/, '');
  const result = await browser.execute(async (apiBase: string) => {
    const username =
      sessionStorage.getItem('faims.activeUsername')?.trim() || undefined;
    const res = await fetch(`${apiBase}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-FAIMS-Auth-Mode': 'cookie',
      },
      body: JSON.stringify(username ? {username} : {}),
    });
    const body = await res.json().catch(() => ({}));
    return {ok: res.ok, status: res.status, body};
  }, api);
  if (!result.ok) {
    throw new Error(
      `No Control Centre auth session via refresh cookie (${result.status}: ${JSON.stringify(result.body)}) — loginWeb first`
    );
  }
  const body = result.body as {token?: string};
  if (!body.token) {
    throw new Error(
      `Unexpected /api/auth/refresh response: ${JSON.stringify(result.body)}`
    );
  }
  return body.token;
}

/**
 * Obtain a Control Centre access token using the active browser refresh cookie.
 * Call after a successful `loginWeb` / `loginWebPersona`.
 */
export async function getWebAuthSession(): Promise<WebAuthSession> {
  const token = await refreshWebCookieAccessToken();
  return {token};
}

/**
 * POST /api/auth/refresh — mint a JWT that includes roles granted since login
 * (e.g. PROJECT_ADMIN after creating a notebook). Uses the Control Centre
 * HttpOnly refresh cookie unless an explicit legacy `refreshToken` is passed.
 */
export async function refreshAccessToken(options?: {
  refreshToken?: string;
  accessToken?: string;
}): Promise<string> {
  if (!options?.refreshToken) {
    return await refreshWebCookieAccessToken();
  }
  const api = getConductorUrl().replace(/\/$/, '');
  const result = await browser.execute(
    async (apiBase: string, bearer: string, refresh: string) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (bearer) {
        headers.Authorization = `Bearer ${bearer}`;
      }
      const res = await fetch(`${apiBase}/api/auth/refresh`, {
        method: 'POST',
        headers,
        body: JSON.stringify({refreshToken: refresh}),
      });
      const body = await res.json().catch(() => ({}));
      return {ok: res.ok, status: res.status, body};
    },
    api,
    options.accessToken ?? '',
    options.refreshToken
  );
  if (!result.ok) {
    throw new Error(
      `POST /api/auth/refresh failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
  const body = result.body as {token?: string};
  if (!body.token) {
    throw new Error(
      `Unexpected /api/auth/refresh response: ${JSON.stringify(result.body)}`
    );
  }
  return body.token;
}

/**
 * Admin: POST /api/reset → {code, url}. Does not send email to the test runner.
 */
export async function requestPasswordResetLink(
  email: string,
  token?: string
): Promise<{code: string; url: string}> {
  const authToken = token ?? (await getWebAuthSession()).token;
  const api = getConductorUrl().replace(/\/$/, '');
  const result = await browser.execute(
    async (apiBase: string, bearer: string, targetEmail: string) => {
      const res = await fetch(`${apiBase}/api/reset`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({email: targetEmail}),
      });
      const body = await res.json().catch(() => ({}));
      return {ok: res.ok, status: res.status, body};
    },
    api,
    authToken,
    email
  );
  if (!result.ok) {
    throw new Error(
      `POST /api/reset failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
  const body = result.body as {code?: string; url?: string};
  if (!body.code || !body.url) {
    throw new Error(`Unexpected /api/reset response: ${JSON.stringify(body)}`);
  }
  return {code: body.code, url: body.url};
}

/**
 * Public: PUT /api/reset with code + newPassword (no auth).
 */
export async function completePasswordReset(
  code: string,
  newPassword: string
): Promise<void> {
  const api = getConductorUrl().replace(/\/$/, '');
  const result = await browser.execute(
    async (apiBase: string, resetCode: string, password: string) => {
      const res = await fetch(`${apiBase}/api/reset`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({code: resetCode, newPassword: password}),
      });
      const body = await res.json().catch(() => ({}));
      return {ok: res.ok, status: res.status, body};
    },
    api,
    code,
    newPassword
  );
  if (!result.ok) {
    throw new Error(
      `PUT /api/reset failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
}

async function apiFetchJson(
  path: string,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    token?: string;
  } = {}
): Promise<{ok: boolean; status: number; body: unknown}> {
  const authToken = options.token ?? (await getWebAuthSession()).token;
  const api = getConductorUrl().replace(/\/$/, '');
  return browser.execute(
    async (
      apiBase: string,
      bearer: string,
      apiPath: string,
      method: string,
      bodyJson: string | null
    ) => {
      const res = await fetch(`${apiBase}${apiPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
        },
        body: bodyJson,
      });
      const body = await res.json().catch(() => ({}));
      return {ok: res.ok, status: res.status, body};
    },
    api,
    authToken,
    path,
    options.method ?? 'GET',
    options.body ? JSON.stringify(options.body) : null
  );
}

/**
 * GET /api/teams — every active team visible to the current session. The
 * endpoint is paginated, so this follows `nextStartKey` to the last page.
 */
export async function listTeams(token?: string): Promise<TeamSummary[]> {
  const teams: TeamSummary[] = [];
  let startKey: string | undefined;
  do {
    const query = new URLSearchParams({limit: '500'});
    if (startKey) {
      query.set('startKey', startKey);
    }
    const result = await apiFetchJson(`/api/teams?${query}`, {token});
    if (!result.ok) {
      throw new Error(
        `GET /api/teams failed (${result.status}): ${JSON.stringify(result.body)}`
      );
    }
    const body = result.body as {teams?: TeamSummary[]; nextStartKey?: string};
    teams.push(...(body.teams ?? []));
    startKey = body.nextStartKey;
  } while (startKey);
  return teams;
}

export async function findTeamIdByName(
  nameSubstring: string,
  token?: string
): Promise<string> {
  const teams = await listTeams(token);
  const match = teams.find(t =>
    t.name.toLowerCase().includes(nameSubstring.toLowerCase())
  );
  if (!match) {
    throw new Error(
      `No team matching "${nameSubstring}" (have: ${teams.map(t => t.name).join(', ')})`
    );
  }
  return match._id;
}

function buildRegisterUrl(inviteId: string, redirect?: string): string {
  const api = getConductorUrl().replace(/\/$/, '');
  const target = redirect ?? `${getWebUrl().replace(/\/$/, '')}/auth-return`;
  return `${api}/register?inviteId=${encodeURIComponent(inviteId)}&redirect=${encodeURIComponent(target)}`;
}

/**
 * POST /api/invites/team/:teamId → invite `_id` + Conductor register URL.
 */
export async function createTeamInvite(options: {
  teamId: string;
  name: string;
  role?: string;
  uses?: number;
  expiry?: number;
  token?: string;
  redirect?: string;
}): Promise<InviteSummary> {
  const result = await apiFetchJson(`/api/invites/team/${options.teamId}`, {
    method: 'POST',
    token: options.token,
    body: {
      name: options.name,
      role: options.role ?? 'TEAM_MEMBER',
      uses: options.uses ?? 1,
      expiry: options.expiry ?? Date.now() + 24 * 60 * 60 * 1000,
    },
  });
  if (!result.ok) {
    throw new Error(
      `POST /api/invites/team failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
  const body = result.body as {_id?: string};
  if (!body._id) {
    throw new Error(
      `Unexpected team invite response: ${JSON.stringify(result.body)}`
    );
  }
  return {
    inviteId: body._id,
    registerUrl: buildRegisterUrl(body._id, options.redirect),
  };
}

/**
 * POST /api/invites/notebook/:notebookId → invite `_id` + Conductor register URL.
 */
export async function createNotebookInvite(options: {
  notebookId: string;
  name: string;
  role?: string;
  uses?: number;
  expiry?: number;
  token?: string;
  redirect?: string;
}): Promise<InviteSummary> {
  const result = await apiFetchJson(
    `/api/invites/notebook/${options.notebookId}`,
    {
      method: 'POST',
      token: options.token,
      body: {
        name: options.name,
        role: options.role ?? 'PROJECT_GUEST',
        uses: options.uses ?? 1,
        expiry: options.expiry ?? Date.now() + 24 * 60 * 60 * 1000,
      },
    }
  );
  if (!result.ok) {
    throw new Error(
      `POST /api/invites/notebook failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
  const body = result.body as {_id?: string};
  if (!body._id) {
    throw new Error(
      `Unexpected notebook invite response: ${JSON.stringify(result.body)}`
    );
  }
  return {
    inviteId: body._id,
    registerUrl: buildRegisterUrl(body._id, options.redirect),
  };
}

/**
 * POST /api/invites/global → invite `_id` + Conductor register URL.
 */
export async function createGlobalInvite(options: {
  name: string;
  role?: string;
  uses?: number;
  expiry?: number;
  token?: string;
  redirect?: string;
}): Promise<InviteSummary> {
  const result = await apiFetchJson('/api/invites/global', {
    method: 'POST',
    token: options.token,
    body: {
      name: options.name,
      role: options.role ?? 'GENERAL_CREATOR',
      uses: options.uses ?? 1,
      expiry: options.expiry ?? Date.now() + 24 * 60 * 60 * 1000,
    },
  });
  if (!result.ok) {
    throw new Error(
      `POST /api/invites/global failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
  const body = result.body as {_id?: string};
  if (!body._id) {
    throw new Error(
      `Unexpected global invite response: ${JSON.stringify(result.body)}`
    );
  }
  return {
    inviteId: body._id,
    registerUrl: buildRegisterUrl(body._id, options.redirect),
  };
}

/**
 * POST /api/notebooks — create from template. Returns the new notebook id.
 */
export async function createNotebookFromTemplate(options: {
  name: string;
  templateId?: string;
  teamId: string;
  description?: string;
  token?: string;
}): Promise<string> {
  const result = await apiFetchJson('/api/notebooks', {
    method: 'POST',
    token: options.token,
    body: {
      name: options.name,
      template_id: options.templateId ?? SEED_RED_TEMPLATE_ID,
      teamId: options.teamId,
      ...(options.description ? {description: options.description} : {}),
    },
  });
  if (!result.ok) {
    throw new Error(
      `POST /api/notebooks failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
  const body = result.body as {notebook?: string};
  if (!body.notebook) {
    throw new Error(
      `Unexpected create notebook response: ${JSON.stringify(result.body)}`
    );
  }
  return body.notebook;
}

/**
 * PUT /api/notebooks/:id/status — OPEN | CLOSED | ARCHIVED.
 */
export async function setNotebookStatus(options: {
  notebookId: string;
  status: 'OPEN' | 'CLOSED' | 'ARCHIVED';
  token?: string;
}): Promise<void> {
  const result = await apiFetchJson(
    `/api/notebooks/${options.notebookId}/status`,
    {
      method: 'PUT',
      token: options.token,
      body: {status: options.status},
    }
  );
  if (!result.ok) {
    throw new Error(
      `PUT /api/notebooks/${options.notebookId}/status failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
}

/**
 * POST /api/notebooks/:id/delete — permanent destroy (writes a tombstone).
 * `confirmName` must match the survey name exactly.
 */
export async function deleteNotebookPermanently(options: {
  notebookId: string;
  confirmName: string;
  token?: string;
}): Promise<void> {
  const result = await apiFetchJson(
    `/api/notebooks/${options.notebookId}/delete`,
    {
      method: 'POST',
      token: options.token,
      body: {confirmName: options.confirmName},
    }
  );
  if (!result.ok) {
    throw new Error(
      `POST /api/notebooks/${options.notebookId}/delete failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
}

/**
 * GET /api/tombstones/:id — returns status + body (404 when not tombstoned).
 */
export async function getTombstone(
  notebookId: string,
  token?: string
): Promise<{ok: boolean; status: number; body: unknown}> {
  return apiFetchJson(`/api/tombstones/${notebookId}`, {token});
}

/**
 * POST /api/notebooks/:id/users/ — add or remove a project role for a user.
 */
export async function setNotebookUserRole(options: {
  notebookId: string;
  username: string;
  role: string;
  addRole: boolean;
  token?: string;
}): Promise<void> {
  const result = await apiFetchJson(
    `/api/notebooks/${options.notebookId}/users/`,
    {
      method: 'POST',
      token: options.token,
      body: {
        username: options.username,
        role: options.role,
        addrole: options.addRole,
      },
    }
  );
  if (!result.ok) {
    throw new Error(
      `POST /api/notebooks/${options.notebookId}/users/ failed (${result.status}): ${JSON.stringify(result.body)}`
    );
  }
}

/**
 * Create a disposable Red-team notebook, archive it, permanently delete it.
 * Returns the deleted id (which should have a tombstone).
 */
export async function createArchiveAndDeleteNotebook(options: {
  name: string;
  teamId?: string;
  token?: string;
}): Promise<{notebookId: string; name: string}> {
  let token = options.token ?? (await getWebAuthSession()).token;
  const teamId = options.teamId ?? (await findTeamIdByName('Red', token));
  const notebookId = await createNotebookFromTemplate({
    name: options.name,
    teamId,
    token,
  });
  // Creator is granted PROJECT_ADMIN server-side; refresh JWT before lifecycle ops
  token = await refreshAccessToken();
  await setNotebookStatus({
    notebookId,
    status: 'CLOSED',
    token,
  });
  await setNotebookStatus({
    notebookId,
    status: 'ARCHIVED',
    token,
  });
  await deleteNotebookPermanently({
    notebookId,
    confirmName: options.name,
    token,
  });
  return {notebookId, name: options.name};
}
