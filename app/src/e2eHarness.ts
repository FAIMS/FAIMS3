// SPDX-License-Identifier: Apache-2.0
/**
 * Dev/e2e-only browser harness for probing local Pouch + public (proxy) Couch.
 *
 * Enabled when Vite `DEV` is true or `VITE_E2E_HARNESS=true`. Specs reach this
 * via `window.__FAIMS_E2E__` after login + notebook activation.
 */
import {selectActiveUser} from './context/slices/authSlice';
import {
  isActivatedProject,
  selectAllProjects,
} from './context/slices/projectSlice';
import {store} from './context/store';
import {localGetDataDb} from './utils/database';
import {parseNotebookRouteParams} from './utils/notebookRouteParams';

export type FaimsE2eHarness = {
  /** Project id from `/<notebook-plural>/<server>/<projectId>/…` when on a notebook route. */
  getActiveProjectId(): string | undefined;
  listLocalDocIds(projectId: string): Promise<string[]>;
  localHasDoc(projectId: string, docId: string): Promise<boolean>;
  /**
   * Find `rec-*` ids whose AVP `data` string includes `needle` (e.g. e2e notes).
   */
  findRecordIdsByAvpText(projectId: string, needle: string): Promise<string[]>;
  /**
   * True when local Pouch contains `recordId`, every head `frev-*` listed in
   * `record.heads`, and every `avp-*` referenced by those revisions (and, when
   * `expectedAvpText` is given, at least one referenced AVP's string `data`
   * contains it).
   */
  localHasRecordGraph(
    projectId: string,
    recordId: string,
    expectedAvpText?: string
  ): Promise<boolean>;
  /**
   * GET a doc via the project's remote `couchUrl` (public/proxy) with the
   * active JWT. Returns false on 403/404, true on 2xx, null on other errors.
   */
  remoteHasDoc(projectId: string, docId: string): Promise<boolean | null>;
  /**
   * True when the remote proxy has the complete record graph for `recordId`
   * (`rec-*`, every head `frev-*`, and every referenced `avp-*`) at the exact
   * revisions present in local PouchDB (and, when `expectedAvpText` is given,
   * at least one remote AVP's string `data` contains it).
   *
   * Returns false when local or remote docs are missing / behind, null on
   * unexpected transport/HTTP errors or missing remote config.
   */
  remoteHasRecordGraph(
    projectId: string,
    recordId: string,
    expectedAvpText?: string
  ): Promise<boolean | null>;
  waitForLocalDoc(
    projectId: string,
    docId: string,
    timeoutMs?: number
  ): Promise<boolean>;
  waitForRemoteDoc(
    projectId: string,
    docId: string,
    timeoutMs?: number
  ): Promise<boolean>;
};

declare global {
  interface Window {
    __FAIMS_E2E__?: FaimsE2eHarness;
  }
}

type LocalRecordDoc = {
  _id: string;
  _rev: string;
  heads?: unknown;
};

type LocalRevisionDoc = {
  _id: string;
  _rev: string;
  avps?: Record<string, unknown>;
};

type LocalAvpDoc = {
  _id: string;
  _rev: string;
  data?: unknown;
};

type RemoteDocFetchResult =
  | {status: 'ok'; doc: Record<string, unknown>}
  | {status: 'absent'}
  | {status: 'error'};

function avpsContainText(
  avps: Array<{data?: unknown}>,
  needle: string
): boolean {
  return avps.some(
    doc => typeof doc.data === 'string' && doc.data.includes(needle)
  );
}

async function readLocalRecordGraph(
  projectId: string,
  recordId: string
): Promise<{
  rec: LocalRecordDoc;
  revisions: LocalRevisionDoc[];
  avps: LocalAvpDoc[];
} | null> {
  const db = localGetDataDb(projectId);
  try {
    const rec = (await db.get(recordId)) as LocalRecordDoc;
    const headIds = Array.isArray(rec.heads)
      ? rec.heads.filter(
          (id): id is string => typeof id === 'string' && id.length > 0
        )
      : [];
    if (headIds.length === 0) {
      return null;
    }

    const revisions: LocalRevisionDoc[] = [];
    const avpIds = new Set<string>();
    for (const headId of headIds) {
      const rev = (await db.get(headId)) as LocalRevisionDoc;
      revisions.push(rev);
      if (rev.avps && typeof rev.avps === 'object') {
        for (const avpId of Object.values(rev.avps)) {
          if (typeof avpId === 'string' && avpId.length > 0) {
            avpIds.add(avpId);
          }
        }
      }
    }

    const avps: LocalAvpDoc[] = [];
    for (const avpId of avpIds) {
      const avp = (await db.get(avpId)) as LocalAvpDoc;
      avps.push(avp);
    }

    return {rec, revisions, avps};
  } catch {
    return null;
  }
}

async function remoteGetDoc(
  remote: {url: string; token: string},
  docId: string
): Promise<RemoteDocFetchResult> {
  try {
    const res = await fetch(`${remote.url}/${encodeURIComponent(docId)}`, {
      cache: 'no-store',
      headers: {Authorization: `Bearer ${remote.token}`},
    });
    if (res.status === 404 || res.status === 403) {
      return {status: 'absent'};
    }
    if (!res.ok) {
      return {status: 'error'};
    }
    const doc = (await res.json()) as Record<string, unknown>;
    return {status: 'ok', doc};
  } catch {
    return {status: 'error'};
  }
}

function remoteBase(projectId: string): {
  url: string;
  token: string;
} | null {
  const state = store.getState();
  const user = selectActiveUser(state);
  const project = selectAllProjects(state).find(p => p.projectId === projectId);
  const conn =
    project && isActivatedProject(project)
      ? project.database.remote.connectionConfiguration
      : undefined;
  if (!user?.token || !conn?.couchUrl || !conn.databaseName) {
    return null;
  }
  const couchUrl = conn.couchUrl.endsWith('/')
    ? conn.couchUrl
    : `${conn.couchUrl}/`;
  return {
    url: `${couchUrl}${conn.databaseName}`,
    token: user.token,
  };
}

export function installE2eHarness(): void {
  const enabled =
    import.meta.env.DEV === true || import.meta.env.VITE_E2E_HARNESS === 'true';
  if (!enabled) {
    return;
  }

  const harness: FaimsE2eHarness = {
    getActiveProjectId() {
      return parseNotebookRouteParams(window.location.pathname)?.projectId;
    },

    async listLocalDocIds(projectId: string) {
      const db = localGetDataDb(projectId);
      const res = await db.allDocs();
      return res.rows.map(row => row.id);
    },

    async localHasDoc(projectId: string, docId: string) {
      try {
        await localGetDataDb(projectId).get(docId);
        return true;
      } catch {
        return false;
      }
    },

    async findRecordIdsByAvpText(projectId: string, needle: string) {
      const db = localGetDataDb(projectId);
      const res = await db.allDocs({include_docs: true});
      const ids = new Set<string>();
      for (const row of res.rows) {
        const doc = row.doc as {data?: unknown; record_id?: string} | undefined;
        if (
          doc &&
          typeof doc.data === 'string' &&
          doc.data.includes(needle) &&
          typeof doc.record_id === 'string' &&
          doc.record_id.startsWith('rec-')
        ) {
          ids.add(doc.record_id);
        }
      }
      return [...ids];
    },

    async localHasRecordGraph(
      projectId: string,
      recordId: string,
      expectedAvpText?: string
    ) {
      const graph = await readLocalRecordGraph(projectId, recordId);
      if (!graph) {
        return false;
      }
      if (expectedAvpText !== undefined) {
        return avpsContainText(graph.avps, expectedAvpText);
      }
      return true;
    },

    async remoteHasDoc(projectId: string, docId: string) {
      const remote = remoteBase(projectId);
      if (!remote) {
        return null;
      }
      const res = await remoteGetDoc(remote, docId);
      if (res.status === 'ok') {
        return true;
      }
      if (res.status === 'absent') {
        return false;
      }
      return null;
    },

    async remoteHasRecordGraph(
      projectId: string,
      recordId: string,
      expectedAvpText?: string
    ) {
      const remote = remoteBase(projectId);
      if (!remote) {
        return null;
      }
      const local = await readLocalRecordGraph(projectId, recordId);
      if (!local) {
        return false;
      }
      if (
        expectedAvpText !== undefined &&
        !avpsContainText(local.avps, expectedAvpText)
      ) {
        return false;
      }

      for (const doc of [local.rec, ...local.revisions]) {
        const res = await remoteGetDoc(remote, doc._id);
        if (res.status === 'error') {
          return null;
        }
        if (res.status === 'absent' || res.doc._rev !== doc._rev) {
          return false;
        }
      }

      const remoteAvps: Array<{data?: unknown}> = [];
      for (const avp of local.avps) {
        const res = await remoteGetDoc(remote, avp._id);
        if (res.status === 'error') {
          return null;
        }
        if (res.status === 'absent' || res.doc._rev !== avp._rev) {
          return false;
        }
        remoteAvps.push(res.doc);
      }

      if (expectedAvpText !== undefined) {
        return avpsContainText(remoteAvps, expectedAvpText);
      }
      return true;
    },

    async waitForLocalDoc(projectId, docId, timeoutMs = 45000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await this.localHasDoc(projectId, docId)) {
          return true;
        }
        await new Promise(r => setTimeout(r, 500));
      }
      return false;
    },

    async waitForRemoteDoc(projectId, docId, timeoutMs = 45000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const present = await this.remoteHasDoc(projectId, docId);
        if (present === true) {
          return true;
        }
        await new Promise(r => setTimeout(r, 500));
      }
      return false;
    },
  };

  window.__FAIMS_E2E__ = harness;
}
