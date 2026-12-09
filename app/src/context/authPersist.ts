// SPDX-License-Identifier: Apache-2.0
/**
 * Browser builds persist connection metadata without access or refresh tokens.
 * Native builds keep the historical persist config unchanged.
 */

import {createTransform, type Storage} from 'redux-persist';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import storage from 'redux-persist-indexeddb-storage';
import {IS_WEB_PLATFORM} from '../buildconfig';
import type {ActiveUser, ServerMap, TokenInfo} from './slices/authSlice';

/** A connection without its credentials. Non-secret metadata is kept. */
const withoutCredentials = ({
  token: _token,
  refreshToken: _refreshToken,
  ...rest
}: TokenInfo): TokenInfo => rest;

export function stripServerCredentials(servers: ServerMap): ServerMap {
  const stripped: ServerMap = {};
  for (const [serverId, server] of Object.entries(servers ?? {})) {
    const users: ServerMap[string]['users'] = {};
    for (const [username, info] of Object.entries(server?.users ?? {})) {
      users[username] = withoutCredentials(info);
    }
    stripped[serverId] = {users};
  }
  return stripped;
}

export function stripActiveUserCredentials(
  activeUser: ActiveUser | undefined
): ActiveUser | undefined {
  if (!activeUser) {
    return activeUser;
  }
  const {token: _token, ...rest} = activeUser;
  return rest;
}

// redux-persist applies transforms per top-level key of the slice.
const stripServersOnWrite = createTransform(
  stripServerCredentials,
  (servers: ServerMap) => servers,
  {whitelist: ['servers']}
);

const stripActiveUserOnWrite = createTransform(
  stripActiveUserCredentials,
  (activeUser: ActiveUser | undefined) => activeUser,
  {whitelist: ['activeUser']}
);

/**
 * Native config is only `{key, storage}`. Web strips credentials and does not
 * persist `isAuthenticated`, which is recomputed once a token is in memory.
 */
export function buildAuthPersistConfig(
  isWeb: boolean,
  persistStorage: Storage = storage('faims-auth-db')
) {
  const base = {key: 'auth', storage: persistStorage};
  if (!isWeb) {
    return base;
  }
  return {
    ...base,
    blacklist: ['isAuthenticated'],
    transforms: [stripServersOnWrite, stripActiveUserOnWrite],
  };
}

export const authPersistConfig = buildAuthPersistConfig(IS_WEB_PLATFORM);
