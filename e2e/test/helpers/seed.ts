/**
 * Lightweight authenticated API helpers for e2e setup/teardown.
 * Prefer UI flows when they are the workflow under test; use these to obtain
 * invite codes / reset URLs without relying on email delivery.
 */
import {browser} from '@wdio/globals';
import {
  getConductorUrl,
  getPersona,
  getWebUrl,
  type PersonaKey,
} from './env.ts';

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
 * Read Control Centre auth session from localStorage (`user` key).
 * Call after a successful `loginWeb` / `loginWebPersona`.
 */
export async function getWebAuthSession(): Promise<WebAuthSession> {
  const session = await browser.execute(() => {
    const raw = localStorage.getItem('user');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as {token?: string; refreshToken?: string};
      if (!parsed.token) return null;
      return {token: parsed.token, refreshToken: parsed.refreshToken};
    } catch {
      return null;
    }
  });
  if (!session?.token) {
    throw new Error(
      'No Control Centre auth token in localStorage — loginWeb first'
    );
  }
  return session;
}

/**
 * Authenticate a seeded persona directly against Conductor HTTP endpoints
 * (`POST /auth/local` + `POST /api/auth/exchange`) without driving the browser.
 * Ideal for fixture setup/teardown in `before()` / `after()` hooks.
 */
export async function authenticatePersonaApi(
  key: PersonaKey
): Promise<{token: string; refreshToken: string}> {
  const user = getPersona(key);
  const api = getConductorUrl().replace(/\/$/, '');
  const redirect = `${getWebUrl().replace(/\/$/, '')}/`;
  const form = new URLSearchParams({
    action: 'login',
    email: user.email,
    password: user.password,
    redirect,
  });

  const loginRes = await fetch(`${api}/auth/local`, {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: form.toString(),
    redirect: 'manual',
  });
  const location = loginRes.headers.get('location');
  if (!location || !location.includes('exchangeToken=')) {
    throw new Error(
      `POST /auth/local for ${key} did not redirect with exchangeToken (status ${loginRes.status}, location=${location})`
    );
  }
  const exchangeToken = new URL(location).searchParams.get('exchangeToken');
  if (!exchangeToken) {
    throw new Error(`Missing exchangeToken in redirect URL: ${location}`);
  }

  const exchangeRes = await fetch(`${api}/api/auth/exchange`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({exchangeToken}),
  });
  const body = (await exchangeRes.json().catch(() => ({}))) as {
    accessToken?: string;
    refreshToken?: string;
  };
  if (!exchangeRes.ok || !body.accessToken || !body.refreshToken) {
    throw new Error(
      `POST /api/auth/exchange for ${key} failed (${exchangeRes.status}): ${JSON.stringify(body)}`
    );
  }
  return {token: body.accessToken, refreshToken: body.refreshToken};
}

/**
 * POST /api/auth/refresh — mint a JWT that includes roles granted since login
 * (e.g. PROJECT_ADMIN after creating a notebook). Updates Control Centre
 * localStorage when called without explicit tokens and a browser session exists.
 */
export async function refreshAccessToken(options?: {
  refreshToken?: string;
  accessToken?: string;
}): Promise<string> {
  const fromBrowser = !options?.refreshToken;
  const session = options?.refreshToken
    ? {
        token: options.accessToken ?? '',
        refreshToken: options.refreshToken,
      }
    : await getWebAuthSession();
  if (!session.refreshToken) {
    throw new Error(
      'No refresh token available — cannot refresh access token after role grants'
    );
  }
  const api = getConductorUrl().replace(/\/$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (session.token) {
    headers.Authorization = `Bearer ${session.token}`;
  }
  const res = await fetch(`${api}/api/auth/refresh`, {
    method: 'POST',
    headers,
    body: JSON.stringify({refreshToken: session.refreshToken}),
  });
  const body = (await res.json().catch(() => ({}))) as {token?: string};
  if (!res.ok) {
    throw new Error(
      `POST /api/auth/refresh failed (${res.status}): ${JSON.stringify(body)}`
    );
  }
  if (!body.token) {
    throw new Error(
      `Unexpected /api/auth/refresh response: ${JSON.stringify(body)}`
    );
  }
  if (fromBrowser) {
    // Keep Control Centre session in sync when refreshing browser session
    await browser
      .execute((nextToken: string) => {
        const raw = localStorage.getItem('user');
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          parsed.token = nextToken;
          localStorage.setItem('user', JSON.stringify(parsed));
        } catch {
          // ignore
        }
      }, body.token)
      .catch(() => {});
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
  const res = await fetch(`${api}/api/reset`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authToken}`,
    },
    body: JSON.stringify({email}),
  });
  const body = (await res.json().catch(() => ({}))) as {
    code?: string;
    url?: string;
  };
  if (!res.ok) {
    throw new Error(
      `POST /api/reset failed (${res.status}): ${JSON.stringify(body)}`
    );
  }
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
  const res = await fetch(`${api}/api/reset`, {
    method: 'PUT',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({code, newPassword}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      `PUT /api/reset failed (${res.status}): ${JSON.stringify(body)}`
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
  const res = await fetch(`${api}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authToken}`,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  return {ok: res.ok, status: res.status, body};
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
