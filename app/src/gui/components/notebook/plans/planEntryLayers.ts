// SPDX-License-Identifier: Apache-2.0
/**
 * @file The Map Collection plan's planned entries as overlays in the map's
 * Layers panel: one for entries whose record exists and one for entries still
 * pending, listed and painted like the overview map's per-form record layers
 * so users show, hide, restack and restyle them with the same controls.
 *
 * Both are record-form layers (the panel only accepts that kind from a host),
 * keyed by a plan-scoped pseudo form id, and their paint is kept in the
 * project's record-form prefs beside the overview map's.
 */
import {
  normalizeRecordFormLayerPrefs,
  RECORD_FORM_LAYER_KIND,
  RECORD_FORM_LAYER_Z_INDEX_BASE,
  recordFormLayerId,
  type RecordFormLayer,
  type RecordFormLayerPrefs,
  type RecordFormLayersPrefsState,
} from '@faims3/forms';
import type {
  PlanRecordFeature,
  PlanRecordFeatureCollection,
} from './planRecordMapFeatures';

export type PlanEntryStatus = 'created' | 'pending';

/** Panel order, bottom first: pending entries stay on top, as they need work. */
export const PLAN_ENTRY_STATUSES: readonly PlanEntryStatus[] = [
  'created',
  'pending',
];

/** Default stroke for each status, before a user repaints it. */
export const PLAN_ENTRY_LAYER_COLORS: Record<PlanEntryStatus, string> = {
  created: '#238b45',
  pending: '#d94801',
};

export const PLAN_ENTRY_LAYER_NAMES: Record<PlanEntryStatus, string> = {
  created: 'Created',
  pending: 'Not yet created',
};

/** The pseudo form id a plan's status layer is keyed by. */
export const planEntryLayerFormId = (
  planId: string,
  status: PlanEntryStatus
): string => `plan:${planId}:${status}`;

/** The panel id of a plan's status layer. */
export const planEntryLayerId = (
  planId: string,
  status: PlanEntryStatus
): string => recordFormLayerId(planEntryLayerFormId(planId, status));

/** The status a panel id names, if it is one of this plan's layers. */
export const planEntryStatusForLayerId = (
  planId: string,
  id: string
): PlanEntryStatus | undefined =>
  PLAN_ENTRY_STATUSES.find(status => planEntryLayerId(planId, status) === id);

export const defaultPlanEntryLayerPrefs = (
  status: PlanEntryStatus
): RecordFormLayerPrefs => {
  const stroke = PLAN_ENTRY_LAYER_COLORS[status];
  return {
    visible: true,
    opacity: 1,
    zIndex:
      RECORD_FORM_LAYER_Z_INDEX_BASE + PLAN_ENTRY_STATUSES.indexOf(status),
    stroke,
    fill: `${stroke}80`,
    lineWidth: 4,
    pointSize: 7,
  };
};

/**
 * The plan's two status layers for the panel, stored paint merged over the
 * defaults. Both are always listed, so the legend and stack stay put as
 * entries move from pending to created; `extents` (lon/lat) enables pan-to.
 */
export const buildPlanEntryLayers = ({
  planId,
  prefs,
  extents,
}: {
  planId: string;
  prefs: RecordFormLayersPrefsState;
  extents: Partial<Record<PlanEntryStatus, [number, number, number, number]>>;
}): Record<PlanEntryStatus, RecordFormLayer> => {
  const build = (status: PlanEntryStatus): RecordFormLayer => {
    const id = planEntryLayerId(planId, status);
    const extent = extents[status];
    return {
      id,
      formId: planEntryLayerFormId(planId, status),
      name: PLAN_ENTRY_LAYER_NAMES[status],
      kind: RECORD_FORM_LAYER_KIND,
      ...normalizeRecordFormLayerPrefs(
        prefs[id],
        defaultPlanEntryLayerPrefs(status)
      ),
      ...(extent ? {extent4326: extent} : {}),
    };
  };
  return {created: build('created'), pending: build('pending')};
};

/** The prefs with this plan's layers dropped, leaving every other layer's. */
export const withoutPlanEntryLayerPrefs = (
  prefs: RecordFormLayersPrefsState,
  planId: string
): RecordFormLayersPrefsState => {
  const next = {...prefs};
  for (const status of PLAN_ENTRY_STATUSES) {
    delete next[planEntryLayerId(planId, status)];
  }
  return next;
};

/** The plotted features split by whether their entry's record exists. */
export const splitPlanRecordFeatures = (
  collection: PlanRecordFeatureCollection
): Record<PlanEntryStatus, PlanRecordFeatureCollection> => {
  const byStatus: Record<PlanEntryStatus, PlanRecordFeature[]> = {
    created: [],
    pending: [],
  };
  for (const feature of collection.features) {
    byStatus[feature.properties.created ? 'created' : 'pending'].push(feature);
  }
  return {
    created: {type: 'FeatureCollection', features: byStatus.created},
    pending: {type: 'FeatureCollection', features: byStatus.pending},
  };
};
