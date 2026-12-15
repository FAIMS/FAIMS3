// SPDX-License-Identifier: Apache-2.0
import {DataTable} from '@/components/data-table/data-table';
import {getMapLayerTableColumns} from '@/components/tables/map-layers';
import {
  TABLE_ROW_ACTION_BUTTON_CLASS,
  TableRowActionCell,
} from '@/components/tables/table-row-action-cell';
import {Button} from '@/components/ui/button';
import {config} from '@/constants';
import {useIsAuthorisedTo, useRequiredUser} from '@/hooks/auth-hooks';
import {useGetProject} from '@/hooks/queries';
import {
  invalidateMapAssets,
  linkMapAsset,
  unlinkMapAsset,
  usePagedMapAssets,
} from '@/hooks/map-asset-hooks';
import {Action, type MapAssetWithLinkCount} from '@faims3/data-model';
import {useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {ColumnDef} from '@tanstack/react-table';
import {useMemo, useState} from 'react';
import {toast} from 'sonner';

type ProjectMapLayersProps = {
  projectId: string;
};

/** Link or unlink one library layer from this survey. */
function MapLayerLinkAction({
  projectId,
  asset,
  mode,
}: {
  projectId: string;
  asset: MapAssetWithLinkCount;
  mode: 'link' | 'unlink';
}) {
  const user = useRequiredUser();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const {data: project} = useGetProject({user, projectId});
  const canEdit = useIsAuthorisedTo({
    action: Action.UPDATE_PROJECT_DETAILS,
    effectiveRoles: project?.effectiveRoles,
  });
  const label =
    mode === 'link' ? 'Link this map layer' : 'Unlink this map layer';
  const onClick = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!canEdit || pending) {
      return;
    }
    setPending(true);
    try {
      if (mode === 'link') {
        await linkMapAsset({user, assetId: asset._id, projectId});
        toast.success(`Linked ${asset.name}`);
      } else {
        await unlinkMapAsset({user, assetId: asset._id, projectId});
        toast.success(`Unlinked ${asset.name}`);
      }
      await invalidateMapAssets(queryClient, user, asset._id);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : mode === 'link'
            ? 'Could not link this map layer.'
            : 'Could not unlink this map layer.'
      );
    } finally {
      setPending(false);
    }
  };

  if (!canEdit) {
    return null;
  }

  return (
    <TableRowActionCell>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={TABLE_ROW_ACTION_BUTTON_CLASS}
        disabled={pending}
        aria-label={`${label}: ${asset.name}`}
        data-testid={
          mode === 'link'
            ? 'web-project-map-layers-link'
            : 'web-project-map-layers-unlink'
        }
        onClick={event => void onClick(event)}
      >
        {mode === 'link' ? 'Link' : 'Unlink'}
      </Button>
    </TableRowActionCell>
  );
}

/** Layer listing columns, with an optional link/unlink action column. */
function mapLayerColumns({
  projectId,
  mode,
  showAction,
}: {
  projectId: string;
  mode: 'link' | 'unlink';
  showAction: boolean;
}): ColumnDef<MapAssetWithLinkCount>[] {
  const actionColumn: ColumnDef<MapAssetWithLinkCount> = {
    id: mode,
    enableSorting: false,
    enableGlobalFilter: false,
    meta: {
      headerClassName: 'w-px px-2',
      cellClassName: 'w-px px-2',
    },
    header: () => (
      <span className="sr-only">
        {mode === 'link' ? 'Link this map layer' : 'Unlink this map layer'}
      </span>
    ),
    cell: ({row}) => (
      <MapLayerLinkAction
        projectId={projectId}
        asset={row.original}
        mode={mode}
      />
    ),
  };
  const columns = getMapLayerTableColumns();
  return showAction ? [actionColumn, ...columns] : columns;
}

/** Survey tab: link library layers onto this notebook. */
export default function ProjectMapLayers({projectId}: ProjectMapLayersProps) {
  const user = useRequiredUser();
  const navigate = useNavigate();
  const {data: project} = useGetProject({user, projectId});
  const canLink = useIsAuthorisedTo({
    action: Action.UPDATE_PROJECT_DETAILS,
    effectiveRoles: project?.effectiveRoles,
  });
  const linked = usePagedMapAssets({user, projectId});
  // Ready library layers not already linked to this survey. The API applies
  // that filter, so each page is full and nothing is hidden on later pages.
  const available = usePagedMapAssets({
    user,
    linkableToProjectId: projectId,
    enabled: canLink,
  });
  const linkedColumns = useMemo(
    () => mapLayerColumns({projectId, mode: 'unlink', showAction: canLink}),
    [projectId, canLink]
  );
  const availableColumns = useMemo(
    () => mapLayerColumns({projectId, mode: 'link', showAction: true}),
    [projectId]
  );

  /** Open the layer's library detail page. */
  const openLayer = ({_id}: MapAssetWithLinkCount) => {
    void navigate({
      to: '/map-layers/$assetId',
      params: {assetId: _id},
    });
  };

  if (linked.isError || (canLink && available.isError)) {
    return (
      <p className="text-sm text-destructive">Could not load map layers.</p>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-lg font-semibold">Linked Map layers</h2>
          <p className="text-sm text-muted-foreground">
            Users who activate this {config.notebookName} can choose to download
            these layers.
          </p>
        </div>
        <DataTable
          columns={linkedColumns}
          data={linked.assets}
          loading={linked.tableLoading}
          defaultRowsPerPage={linked.pageSize}
          serverPagination={linked.serverPagination}
          onRowClick={openLayer}
          emptyMessage={
            <span data-testid="web-project-map-layers-empty">
              No linked map layers.
            </span>
          }
        />
      </section>
      {canLink ? (
        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-lg font-semibold">Available Map layers</h2>
            <p className="text-sm text-muted-foreground">
              Users can only download a map layer if it is linked to this{' '}
              {config.notebookName}. Ready layers from your library appear
              below.
            </p>
          </div>
          <DataTable
            columns={availableColumns}
            data={available.assets}
            loading={available.tableLoading}
            defaultRowsPerPage={available.pageSize}
            serverPagination={available.serverPagination}
            serverSearch={available.serverSearch}
            onRowClick={openLayer}
            emptyMessage="No available map layers."
          />
        </section>
      ) : null}
    </div>
  );
}
