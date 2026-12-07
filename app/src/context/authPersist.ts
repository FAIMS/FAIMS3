// SPDX-License-Identifier: Apache-2.0
/**
 * Browser builds persist connection metadata without access or refresh tokens.
 * Native builds keep the historical persist config unchanged.
 */

import {createTransform} from 'redux-persist';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import storage from 'redux-persist-indexeddb-storage';
import {IS_WEB_PLATFORM} from '../buildconfig';
import type {AuthState, ServerMap, TokenInfo} from './slices/authSlice';

/** Remove credentials from an auth slice. Non-secret metadata is kept. */
export function stripAuthCredentials(state: AuthState): AuthState {
  const servers: ServerMap = {};
  for (const [serverId, server] of Object.entries(state.servers ?? {})) {
    const users: {[username: string]: TokenInfo} = {};
    for (const [username, info] of Object.entries(server?.users ?? {})) {
      users[username] = {
        ...info,
        token: '',
        refreshToken: undefined,
      };
    }
    servers[serverId] = {users};
  }
  return {
    ...state,
    servers,
    activeUser: state.activeUser ? {...state.activeUser, token: ''} : undefined,
  };
}

const stripOnWrite = createTransform(
  (inbound: AuthState) => stripAuthCredentials(inbound),
  (outbound: AuthState) => outbound
);

/** Native config is only `{key, storage}`. Web adds the credential strip. */
export function buildAuthPersistConfig(isWeb: boolean) {
  const base = {key: 'auth', storage: storage('faims-auth-db')};
  if (!isWeb) {
    return base;
  }
  return {...base, transforms: [stripOnWrite]};
}

export const authPersistConfig = buildAuthPersistConfig(IS_WEB_PLATFORM);
