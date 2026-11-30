// SPDX-License-Identifier: Apache-2.0
/**
 * @file The Map Collection plan's record map: every planned entry's geometry
 * plotted from the plan itself (no record hydration, so it works offline and
 * before any record exists), split into a "Created" and a "Not yet created"
 * overlay. Tapping a feature offers to open or create the record.
 *
 * A sibling of the notebook's OverviewMap, which plots saved record geometry:
 * both sit on @faims3/forms' MapComponent, list their overlays in its Layers
 * panel beside the base maps and the notebook's map layers, share the panel's
 * vector paint, and share mapTaps' tap handling.
 */
import {type MapCollectionPlanEntry} from '@faims3/data-model';
import {
  applyRecordFormLayerPaint,
  applyRecordFormLayerPatch,
  contextualVectorStyle,
  MapComponent,
  prefsFromRecordFormLayer,
  readRecordFormLayerPrefs,
  selectedVectorStyle,
  writeRecordFormLayerPrefs,
  type RecordFormLayerPatch,
} from '@faims3/forms';
import {Alert, Box, Button, Popover, Typography} from '@mui/material';
import {Extent} from 'ol/extent';
import {FeatureLike} from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import VectorLayer from 'ol/layer/Vector';
import Map from 'ol/Map';
import {transformExtent} from 'ol/proj';
import VectorSource from 'ol/source/Vector';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {getMapConfig} from '../../../../buildconfig';
import {
  isOpeningTapBackdropClick,
  listenForMapTaps,
  popoverAnchorForPixel,
  SHORT_WAIT_CONSTANT,
} from '../mapTaps';
import {
  buildPlanEntryLayers,
  defaultPlanEntryLayerPrefs,
  PLAN_ENTRY_STATUSES,
  planEntryStatusForLayerId,
  splitPlanRecordFeatures,
  withoutPlanEntryLayerPrefs,
  type PlanEntryStatus,
} from './planEntryLayers';
import {
  type PlanRecordFeatureCollection,
  type PlanRecordFeatureProps,
} from './planRecordMapFeatures';

type LonLatExtent = [number, number, number, number];

export type PlanRecordMapProps = {
  /** The project whose map-layer prefs the overlays' paint is kept with. */
  projectId: string;
  planId: string;
  features: PlanRecordFeatureCollection;
  /** The entries, to describe the tapped one. */
  entries: Record<string, MapCollectionPlanEntry>;
  /** Each pre-filled field's label, keyed by field id. */
  fieldLabels: Record<string, string>;
  /** What one record is called, e.g. the form's label. */
  recordLabel: string;
  canCreateRecord: boolean;
  onCreate: (reference: string) => void;
  onOpen: (planReference: string) => void;
};

/** A stable key for what is plotted, so a re-render with equal features does not replot. */
const featuresSyncKey = (collection: PlanRecordFeatureCollection): string =>
  collection.features
    .map(f => `${f.properties.planReference}:${f.properties.created ? 1 : 0}`)
    .join('|');

/** Replace a layer's features with a collection, and report its lon/lat extent. */
const plotCollection = ({
  map,
  layer,
  collection,
}: {
  map: Map;
  layer: VectorLayer<VectorSource>;
  collection: PlanRecordFeatureCollection;
}): LonLatExtent | undefined => {
  const source = layer.getSource();
  if (!source) return undefined;
  source.clear();
  if (collection.features.length === 0) return undefined;
  try {
    source.addFeatures(
      new GeoJSON().readFeatures(collection, {
        dataProjection: 'EPSG:4326',
        featureProjection: map.getView().getProjection(),
      })
    );
  } catch (error) {
    console.error('Failed to parse planned geometry:', error);
    return undefined;
  }
  const sourceExtent = source.getExtent();
  if (!sourceExtent || sourceExtent.some(val => !isFinite(val))) {
    return undefined;
  }
  const extent = transformExtent(
    sourceExtent,
    map.getView().getProjection(),
    'EPSG:4326'
  );
  return extent.some(val => !isFinite(val))
    ? undefined
    : (extent as LonLatExtent);
};

const unionExtents = (extents: LonLatExtent[]): Extent | undefined =>
  extents.length === 0
    ? undefined
    : extents.reduce((acc, e) => [
        Math.min(acc[0], e[0]),
        Math.min(acc[1], e[1]),
        Math.max(acc[2], e[2]),
        Math.max(acc[3], e[3]),
      ]);

export const PlanRecordMap = ({
  projectId,
  planId,
  features,
  entries,
  fieldLabels,
  recordLabel,
  canCreateRecord,
  onCreate,
  onOpen,
}: PlanRecordMapProps) => {
  const [map, setMap] = useState<Map | undefined>(undefined);
  const [selected, setSelected] = useState<PlanRecordFeatureProps | null>(null);
  const [anchor, setAnchor] = useState<{left: number; top: number} | null>(
    null
  );
  const [featuresExtent, setFeaturesExtent] = useState<Extent | undefined>();
  const [statusExtents, setStatusExtents] = useState<
    Partial<Record<PlanEntryStatus, LonLatExtent>>
  >({});
  const [buttonsEnabled, setButtonsEnabled] = useState(false);
  const [layerPrefs, setLayerPrefs] = useState(() =>
    readRecordFormLayerPrefs(projectId)
  );

  const layersRef = useRef(
    new globalThis.Map<PlanEntryStatus, VectorLayer<VectorSource>>()
  );
  const selectedRef = useRef<PlanRecordFeatureProps | null>(null);
  const popoverOpenedAtRef = useRef<number>(0);

  useEffect(() => {
    setLayerPrefs(readRecordFormLayerPrefs(projectId));
  }, [projectId]);

  const entryLayers = useMemo(
    () =>
      buildPlanEntryLayers({planId, prefs: layerPrefs, extents: statusExtents}),
    [planId, layerPrefs, statusExtents]
  );
  const entryLayersRef = useRef(entryLayers);
  entryLayersRef.current = entryLayers;
  const panelLayers = useMemo(
    () => PLAN_ENTRY_STATUSES.map(status => entryLayers[status]),
    [entryLayers]
  );

  const updateEntryLayer = useCallback(
    (id: string, patch: RecordFormLayerPatch) => {
      const status = planEntryStatusForLayerId(planId, id);
      if (!status) return;
      setLayerPrefs(current => {
        const next = applyRecordFormLayerPatch(
          current,
          id,
          patch,
          prefsFromRecordFormLayer(entryLayersRef.current[status])
        );
        writeRecordFormLayerPrefs(projectId, next);
        return next;
      });
    },
    [planId, projectId]
  );

  const resetEntryLayers = useCallback(() => {
    setLayerPrefs(current => {
      // Leave the overview map's per-form prefs alone
      const next = withoutPlanEntryLayerPrefs(current, planId);
      writeRecordFormLayerPrefs(projectId, next);
      return next;
    });
  }, [planId, projectId]);

  // Keep the ref in sync so the layers' style function can highlight the selection
  useEffect(() => {
    selectedRef.current = selected;
    for (const layer of layersRef.current.values()) layer.changed();
    if (!selected) return;
    // The tap that opened the popover must not also press its button
    setButtonsEnabled(false);
    const id = setTimeout(() => setButtonsEnabled(true), SHORT_WAIT_CONSTANT);
    return () => clearTimeout(id);
  }, [selected]);

  // One persistent layer per status, so panel paint and stacking hold while
  // entries move from pending to created
  useEffect(() => {
    if (!map) return;
    for (const status of PLAN_ENTRY_STATUSES) {
      const layer = new VectorLayer({
        source: new VectorSource(),
        style: (olFeature: FeatureLike) => {
          const spec =
            entryLayersRef.current[status] ??
            defaultPlanEntryLayerPrefs(status);
          const isSelected =
            selectedRef.current?.reference === olFeature.get('reference');
          return isSelected
            ? selectedVectorStyle(spec)
            : contextualVectorStyle(spec);
        },
      });
      applyRecordFormLayerPaint(layer, entryLayersRef.current[status]);
      map.addLayer(layer);
      layersRef.current.set(status, layer);
    }
    return () => {
      for (const layer of layersRef.current.values()) map.removeLayer(layer);
      layersRef.current.clear();
    };
  }, [map]);

  const featuresRef = useRef(features);
  featuresRef.current = features;
  const syncKey = featuresSyncKey(features);

  useEffect(() => {
    if (!map || layersRef.current.size === 0) return;
    const byStatus = splitPlanRecordFeatures(featuresRef.current);
    const next: Partial<Record<PlanEntryStatus, LonLatExtent>> = {};
    for (const status of PLAN_ENTRY_STATUSES) {
      const layer = layersRef.current.get(status);
      if (!layer) continue;
      const extent = plotCollection({
        map,
        layer,
        collection: byStatus[status],
      });
      if (extent) next[status] = extent;
    }
    setStatusExtents(next);
    // Fit only the first time there is geometry; refitting on every change
    // (a record created) would make the map jump under the user
    const overall = unionExtents(Object.values(next));
    if (overall) setFeaturesExtent(current => current ?? overall);
  }, [map, syncKey]);

  useEffect(() => {
    for (const status of PLAN_ENTRY_STATUSES) {
      const layer = layersRef.current.get(status);
      if (!layer) continue;
      applyRecordFormLayerPaint(layer, entryLayers[status]);
      layer.changed();
    }
  }, [entryLayers]);

  useEffect(() => {
    if (!map) return;
    return listenForMapTaps({
      map,
      onTap: pixel => {
        const hit = map.forEachFeatureAtPixel(
          pixel,
          olFeature => {
            const props = olFeature.getProperties();
            return props.planReference
              ? (props as PlanRecordFeatureProps)
              : undefined;
          },
          {hitTolerance: 10}
        );
        if (!hit) return;
        popoverOpenedAtRef.current = Date.now();
        setAnchor(popoverAnchorForPixel({map, pixel}));
        setSelected({
          reference: hit.reference,
          planReference: hit.planReference,
          created: hit.created,
        });
      },
    });
  }, [map]);

  const handleClose = (
    _event: object,
    reason: 'backdropClick' | 'escapeKeyDown'
  ) => {
    if (
      isOpeningTapBackdropClick({
        reason,
        openedAt: popoverOpenedAtRef.current,
      })
    ) {
      return;
    }
    setSelected(null);
    setAnchor(null);
  };

  const selectedEntry = selected ? entries[selected.reference] : undefined;

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        minWidth: 0,
        height: {
          xs: 'clamp(320px, 55vh, 600px)',
          sm: 'clamp(400px, 60vh, 600px)',
        },
        mt: {xs: 1, sm: 2.5},
      }}
      data-testid="plan-record-map"
    >
      {/* The map still shows the notebook's map layers with nothing planned */}
      {features.features.length === 0 && (
        <Alert severity="info" sx={{mb: 1}}>
          This plan has no planned records to map.
        </Alert>
      )}
      <Box sx={{display: 'flex', gap: 2, mb: 1, fontSize: '0.85rem'}}>
        {PLAN_ENTRY_STATUSES.map(status => (
          <Legend
            key={status}
            color={entryLayers[status].stroke}
            label={entryLayers[status].name}
          />
        ))}
      </Box>
      <MapComponent
        parentSetMap={setMap}
        extent={featuresExtent}
        config={getMapConfig()}
        autoFlyToCurrentLocation={false}
        enableFullscreen
        recordLayers={panelLayers}
        onUpdateRecordLayer={updateEntryLayer}
        onResetRecordLayers={resetEntryLayers}
      />
      <Popover
        open={!!selected && !!anchor}
        onClose={handleClose}
        anchorReference="anchorPosition"
        anchorPosition={anchor ?? {left: 0, top: 0}}
        transformOrigin={{vertical: 'bottom', horizontal: 'center'}}
        marginThreshold={24}
        slotProps={{
          paper: {
            sx: {maxWidth: 'min(320px, calc(100vw - 48px))', minWidth: 0},
          },
        }}
      >
        {selected && selectedEntry && (
          <Box sx={{p: 1.5, minWidth: 200}}>
            <Typography variant="subtitle1" sx={{fontWeight: 600}}>
              {recordLabel}: {selected.reference}
            </Typography>
            <Typography variant="body2" component="div" sx={{mt: 0.5}}>
              {Object.entries(selectedEntry.fields).map(([key, value]) => (
                <div key={key}>
                  <strong>{fieldLabels[key] ?? key}:</strong> {String(value)}
                </div>
              ))}
            </Typography>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{display: 'block', mt: 0.5}}
            >
              {selected.created ? 'Record created' : 'Not yet created'}
            </Typography>
            {selected.created ? (
              <Button
                variant="contained"
                size="small"
                sx={{mt: 1.5}}
                disabled={!buttonsEnabled}
                onClick={() => onOpen(selected.planReference)}
              >
                View record
              </Button>
            ) : (
              canCreateRecord && (
                <Button
                  variant="contained"
                  size="small"
                  sx={{mt: 1.5}}
                  disabled={!buttonsEnabled}
                  onClick={() => onCreate(selected.reference)}
                >
                  Create record
                </Button>
              )
            )}
          </Box>
        )}
      </Popover>
    </Box>
  );
};

const Legend = ({color, label}: {color: string; label: string}) => (
  <Box sx={{display: 'flex', alignItems: 'center', gap: 0.75}}>
    <Box
      sx={{
        width: 12,
        height: 12,
        borderRadius: '50%',
        backgroundColor: color,
        border: '2px solid #fff',
        boxShadow: '0 0 0 1px rgba(0,0,0,0.2)',
      }}
    />
    <span>{label}</span>
  </Box>
);
