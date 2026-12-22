// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: routes.tsx
 * Description:
 *   TODO
 */

import {AvpUpdateMode, RecordID} from '@faims3/data-model';
import {config} from '../buildconfig';

export const INDEX = '/';
export const SIGN_IN = '/signin/';
export const AUTH_RETURN = '/auth-return/';
export const NOT_FOUND = '/not-found';
export const INDIVIDUAL_NOTEBOOK_ROUTE = `/${config.notebookNamePlural}/`;
export const NOTEBOOK_LIST_ROUTE = '/';
export const ABOUT_BUILD = '/about-build';
export const OFFLINE_MAPS = '/offline-maps';
export const OFFLINE_MAP_REGIONS = `${OFFLINE_MAPS}/regions`;
export const OFFLINE_MAP_LAYERS = `${OFFLINE_MAPS}/layers`;

/**
 * Same-app path from `?from=`, or undefined if missing or not a relative path.
 * Rejects protocol-relative and absolute URLs so back cannot leave the app.
 */
export function safeReturnPath(
  from: string | null | undefined
): string | undefined {
  if (
    !from ||
    !from.startsWith('/') ||
    from.startsWith('//') ||
    from.includes('://')
  ) {
    return undefined;
  }
  return from;
}

/**
 * @returns /offline-maps/layers, optionally with `?from=` so Back returns
 * to the screen that opened the manager (e.g. survey settings).
 */
export function getOfflineMapLayersRoute({from}: {from?: string} = {}) {
  if (!from) {
    return OFFLINE_MAP_LAYERS;
  }
  return `${OFFLINE_MAP_LAYERS}?${new URLSearchParams({from}).toString()}`;
}

/**
 * @returns /offline-maps/layers/<assetId>
 */
export function getOfflineMapLayerPreviewRoute({assetId}: {assetId: string}) {
  return `${OFFLINE_MAP_LAYERS}/${encodeURIComponent(assetId)}`;
}
export const OFFLINE_MAP_NEW = `${OFFLINE_MAPS}/new`;
export const AUTOINCREMENT = '/autoincrements/';
export const PROJECT_ATTACHMENT = '/attachment/';
export const SWITCH_ORG = '/switch-organisation';
export const HELP = '/help';
export const USER_ACTIVE_TESTR = '/test';
export const POUCH_EXPLORER = '/pouchDB';

const EDIT_RECORD_SEGMENT = 'records';
const VIEW_RECORD_SEGMENT = 'view-record';

/**
 * The plan on screen, optional so a notebook with no plan view still resolves.
 * The tab within a view is not here: it lives in the view's own context, so a
 * plan gains screens of its own without the route gaining segments.
 */
export const NOTEBOOK_ROUTE_PATH = `${INDIVIDUAL_NOTEBOOK_ROUTE}:serverId/:projectId/:planId?`;
export const EDIT_RECORD_ROUTE_PATH = `${EDIT_RECORD_SEGMENT}/:recordId`;
export const VIEW_RECORD_ROUTE_PATH = `${VIEW_RECORD_SEGMENT}/:recordId`;

/**
 * @returns /<notebook-plural>/<server>/<project>[/<plan>]
 */
export function getNotebookRoute({
  serverId,
  projectId,
  planId,
}: {
  serverId: string;
  projectId: string;
  planId?: string;
}) {
  return (
    INDIVIDUAL_NOTEBOOK_ROUTE +
    [serverId, projectId, planId].filter(Boolean).join('/')
  );
}

/**
 * Whether a path is somewhere inside the notebook, whichever plan is on screen.
 */
export function isWithinNotebook(
  pathname: string,
  {serverId, projectId}: {serverId: string; projectId: string}
) {
  const root = getNotebookRoute({serverId, projectId});
  return pathname === root || pathname.startsWith(`${root}/`);
}

/** The notebook a record link nests under: ids from the project, plan from the route. */
export type RecordRouteNotebook = {
  serverId: string;
  projectId: string;
  planId?: string;
};

/**
 * @returns /<notebook-plural>/<server>/<project>[/<plan>]/records/<recordId>
 */
export function getEditRecordRoute({
  recordId,
  mode,
  ...notebook
}: RecordRouteNotebook & {
  recordId: RecordID;
  mode?: AvpUpdateMode;
}) {
  return (
    `${getNotebookRoute(notebook)}/${EDIT_RECORD_SEGMENT}/${recordId}` +
    (mode ? `?mode=${mode}` : '')
  );
}

/**
 * @returns /<notebook-plural>/<server>/<project>[/<plan>]/view-record/<recordId>
 */
export function getViewRecordRoute({
  recordId,
  revisionId,
  ...notebook
}: RecordRouteNotebook & {
  recordId: RecordID;
  revisionId?: RecordID;
}) {
  return (
    `${getNotebookRoute(notebook)}/${VIEW_RECORD_SEGMENT}/${recordId}` +
    (revisionId ? `?revisionId=${revisionId}` : '')
  );
}

/**
 * Generates the edit route for a downloaded offline map.
 *
 * @returns /offline-maps/map/<offlineMapId>
 */
export function getOfflineMapEditRoute({offlineMapId}: {offlineMapId: string}) {
  return `${OFFLINE_MAPS}/map/${offlineMapId}`;
}
