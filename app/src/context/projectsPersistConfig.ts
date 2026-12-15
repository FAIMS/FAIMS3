// SPDX-License-Identifier: Apache-2.0

import {createTransform} from 'redux-persist';
import type {
  ActivatedProject,
  ServerIdToServerMap,
} from './slices/projectSlice';

/**
 * Project-slice fields excluded from redux-persist.
 * A reload must re-run initialise and must not restore a stuck spinner.
 */
export const PROJECTS_PERSIST_BLACKLIST = [
  'isInitialised',
  'activatingProjects',
] as const;

const withoutDatabaseToken = (project: ActivatedProject): ActivatedProject => {
  const {jwtToken: _jwtToken, ...connectionConfiguration} =
    project.database.remote.connectionConfiguration;
  return {
    ...project,
    database: {
      ...project.database,
      remote: {...project.database.remote, connectionConfiguration},
    },
  };
};

/** Drop the CouchDB access token from every activated notebook. */
export function stripProjectCredentials(
  servers: ServerIdToServerMap
): ServerIdToServerMap {
  const stripped: ServerIdToServerMap = {};
  for (const [serverId, server] of Object.entries(servers ?? {})) {
    const activated: Record<string, ActivatedProject> = {};
    for (const [projectId, project] of Object.entries(
      server?.activated ?? {}
    )) {
      activated[projectId] = withoutDatabaseToken(project);
    }
    stripped[serverId] = {...server, activated};
  }
  return stripped;
}

/** Browser builds only. redux-persist applies transforms per top-level key. */
export const stripProjectCredentialsOnWrite = createTransform(
  stripProjectCredentials,
  (servers: ServerIdToServerMap) => servers,
  {whitelist: ['servers']}
);
