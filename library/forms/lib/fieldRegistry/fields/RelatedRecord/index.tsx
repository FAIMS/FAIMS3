// SPDX-License-Identifier: Apache-2.0
import {schemaWithAbsent} from '../../../validationModule/readableErrors';
import {
  canDeleteProjectRecord,
  canEditProjectRecord,
  HydratedRecord,
  relatedLinkWrites,
  relatedRecordAvpEntries,
} from '@faims3/data-model';
import AddIcon from '@mui/icons-material/Add';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import LinkIcon from '@mui/icons-material/Link';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import SearchIcon from '@mui/icons-material/Search';
import {useBackgroundTaskStore} from '../../../backgroundTasks';
import {RecordDeleteConfirmDialog} from '../../../components/RecordDeleteConfirmDialog';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  Skeleton,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQueryClient,
  UseQueryResult,
} from '@tanstack/react-query';
import {useMemo, useState} from 'react';
import {FullFormManagerConfig} from '../../../formModule/formManagers/types';
import {BaseFieldParameters} from '@faims3/data-model';
import {FormFieldContextProps} from '../../../formModule/types';
import {
  RELATED_HYDRATION_QUERY_KEY,
  RelatedRecordRenderer,
} from '../../../rendering/fields/view/specialised/RelatedRecord';
import {FieldInfo} from '../../types';
import FieldWrapper from '../wrappers/FieldWrapper';
import {
  FieldValueEntry,
  FullRelatedRecordFieldProps,
  RelatedFieldValue,
  relatedFieldValueSchema,
  RelatedRecordFieldProps,
  relatedRecordPropsSchema,
} from './types';

/**
 * Related record field: create new records of a related type, link existing ones,
 * and list links with navigation. Relationships are either Child (stored under
 * `parent` on the child) or Linked (stored under `linked` on both sides). This
 * file owns the editor UI; the view renderer lives under rendering/fields/view.
 */

// ============================================================================
// UI Components
// ============================================================================

interface RelatedRecordListItemProps {
  link: FieldValueEntry;
  queryResult: UseQueryResult<HydratedRecord | undefined, Error>;
  onNavigate: (recordId: string) => void;
  onOpenActionsMenu?: (anchor: HTMLElement, link: FieldValueEntry) => void;
}

const RelatedRecordListItem = ({
  link,
  queryResult,
  onNavigate,
  onOpenActionsMenu,
}: RelatedRecordListItemProps) => {
  const {data, isLoading, isError, error} = queryResult;

  // 1. Loading State - skeletons
  if (isLoading) {
    return (
      <ListItem disablePadding divider>
        <ListItemButton disabled>
          <ListItemIcon sx={{minWidth: 40}}>
            <CircularProgress size={20} />
          </ListItemIcon>
          <ListItemText
            primary={<Skeleton animation="wave" height={20} width="60%" />}
            secondary={<Skeleton animation="wave" height={16} width="40%" />}
          />
        </ListItemButton>
      </ListItem>
    );
  }

  // 2. Error State: Show ID and Error Icon
  if (isError || !data) {
    const errorMessage = error instanceof Error ? error.message : 'Load failed';
    return (
      <ListItem disablePadding divider>
        <ListItemButton onClick={() => onNavigate(link.record_id)}>
          <ListItemIcon sx={{minWidth: 40}}>
            <Tooltip title={`Error: ${errorMessage}`}>
              <ErrorOutlineIcon color="error" fontSize="small" />
            </Tooltip>
          </ListItemIcon>
          <ListItemText
            primary={link.record_id}
            secondary={link.relation_type_vocabPair[0] + ' (Load Error)'}
            slotProps={{
              primary: {
                variant: 'body2',
                color: 'error',
                sx: {fontFamily: 'monospace', overflowWrap: 'break-word'},
              },
            }}
          />
        </ListItemButton>
      </ListItem>
    );
  }

  // Deleted records: omit from the list; the parent block may still show a hint.
  if (data.record.deleted || data.revision.deleted) {
    return null;
  }

  // True when we have a real HRID (templated string), false when we're
  // falling back to the raw record id because no HRID was configured.
  const isHumanReadableHrid = data.hrid !== link.record_id;

  // 3. Success State: Hydrated Data
  return (
    <ListItem
      disablePadding
      divider
      secondaryAction={
        onOpenActionsMenu ? (
          <IconButton
            edge="end"
            aria-label="Related record actions"
            size="small"
            onClick={e => {
              e.stopPropagation();
              onOpenActionsMenu(e.currentTarget, link);
            }}
          >
            <MoreVertIcon fontSize="small" />
          </IconButton>
        ) : undefined
      }
    >
      <ListItemButton
        onClick={() => onNavigate(link.record_id)}
        title="Click to view record"
        sx={{minWidth: 0}}
      >
        <ListItemIcon sx={{minWidth: 40}}>
          <LinkIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText
          primary={data.hrid}
          sx={{minWidth: 0}}
          slotProps={{
            primary: {
              variant: 'body2',
              sx: {
                fontWeight: isHumanReadableHrid ? 'bold' : 'normal',
                overflowWrap: 'break-word',
                // Monospace only as a fallback when no real HRID was configured
                // (i.e. we're showing the opaque record id). Real HRIDs use the
                // theme's default font.
                ...(isHumanReadableHrid ? {} : {fontFamily: 'monospace'}),
              },
            },
          }}
        />
      </ListItemButton>
    </ListItem>
  );
};

// ============================================================================
// Link Existing Record Dialog
// ============================================================================

interface LinkExistingDialogProps {
  open: boolean;
  onClose: () => void;
  onSelect: (record: HydratedRecord) => Promise<void>;
  config: FullFormManagerConfig;
  relatedType: string;
  relationType: string;
  currentRecordId: string;
  excludedRecordIds: string[];
}

const LinkExistingDialog = ({
  open,
  onClose,
  onSelect,
  config,
  relatedType,
  relationType,
  excludedRecordIds,
  currentRecordId,
}: LinkExistingDialogProps) => {
  const [searchFilter, setSearchFilter] = useState('');

  // Paginated catalog of the related form type; infinite scroll via
  // `fetchNextPage`. `enabled: open` skips fetching until the dialog opens.
  const {
    data,
    isLoading,
    isError,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['linkable-records', relatedType],
    queryFn: async ({pageParam}) => {
      return config.dataEngine().form.getHydratedRecords({
        formId: relatedType,
        limit: 25,
        startKey: pageParam,
      });
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: lastPage =>
      lastPage.hasMore ? lastPage.nextStartKey : undefined,
    enabled: open,
    staleTime: 0,
    refetchOnMount: 'always',
    networkMode: 'always',
  });

  // Flatten pages and filter out already-linked records + apply search
  const filteredRecords = useMemo(() => {
    if (!data?.pages) return [];

    // Set of record IDs we've already linked to from this field
    const excludedSet = new Set(excludedRecordIds);
    const allRecords = data.pages.flatMap(page => page.records);

    // Determine which relationship array to check based on relation type
    // If we're creating a Child relationship, the target record will have us as a "parent"
    // If we're creating a Linked relationship, the target record will have us as "linked"
    const relationshipKey: 'parent' | 'linked' =
      relationType === 'faims-core::Child' ? 'parent' : 'linked';

    return allRecords.filter(recordHydrationResult => {
      // Successful records only
      if (!recordHydrationResult.success) return false;

      if (recordHydrationResult.record.revision.deleted) return false;

      // Exclude records we've already linked to from this field
      if (excludedSet.has(recordHydrationResult.record.record._id))
        return false;

      // Check if this record already has a relationship of the relevant type
      // pointing back to the current record
      const existingRelationships =
        recordHydrationResult.record.revision.relationship?.[relationshipKey];

      if (existingRelationships && existingRelationships.length > 0) {
        // Filter out if any existing relationship points to the current record
        const alreadyLinkedToCurrentRecord = existingRelationships.some(
          rel => rel.recordId === currentRecordId
        );
        if (alreadyLinkedToCurrentRecord) {
          return false;
        }
      }

      // Apply search filter (case-insensitive match on hrid or recordId)
      if (searchFilter.trim()) {
        const lowerFilter = searchFilter.toLowerCase();
        return (
          recordHydrationResult.record.hrid
            .toLowerCase()
            .includes(lowerFilter) ||
          recordHydrationResult.record.record._id
            .toLowerCase()
            .includes(lowerFilter)
        );
      }

      return true;
    });
  }, [data, excludedRecordIds, searchFilter, relationType, currentRecordId]);

  // Caller persists the link on both records; we only reset local dialog state.
  const handleSelect = async (record: HydratedRecord) => {
    await onSelect(record);
    onClose();
    setSearchFilter('');
  };

  const handleClose = () => {
    onClose();
    setSearchFilter('');
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>Link Existing Record</DialogTitle>
      <DialogContent>
        {/* Search/Filter Input */}
        <TextField
          fullWidth
          size="small"
          placeholder="Filter by ID..."
          value={searchFilter}
          onChange={e => setSearchFilter(e.target.value)}
          sx={{mb: 2, mt: 1}}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" color="action" />
                </InputAdornment>
              ),
            },
          }}
        />

        {/* Loading State */}
        {isLoading && (
          <List dense>
            {[1, 2, 3].map(i => (
              <ListItem key={i} disablePadding divider>
                <ListItemButton disabled>
                  <ListItemIcon sx={{minWidth: 40}}>
                    <CircularProgress size={20} />
                  </ListItemIcon>
                  <ListItemText
                    primary={
                      <Skeleton animation="wave" height={20} width="60%" />
                    }
                    secondary={
                      <Skeleton animation="wave" height={16} width="40%" />
                    }
                  />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        )}

        {/* Error State */}
        {isError && (
          <Alert severity="error" sx={{mb: 2}}>
            {error instanceof Error
              ? error.message
              : 'Failed to load available records'}
          </Alert>
        )}

        {/* Empty State */}
        {!isLoading && !isError && filteredRecords.length === 0 && (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{py: 4, textAlign: 'center'}}
          >
            {searchFilter.trim()
              ? 'No matching records found.'
              : 'No available records to link.'}
          </Typography>
        )}

        {/* Records List */}
        {!isLoading && !isError && (
          <Paper variant="outlined">
            <List dense disablePadding sx={{maxHeight: 300, overflow: 'auto'}}>
              {filteredRecords
                .filter(r => r.success)
                .map(recordResult => {
                  const isHumanReadableHrid =
                    recordResult.record.hrid !== recordResult.record.record._id;
                  return (
                    <ListItem
                      key={recordResult.record.record._id}
                      disablePadding
                      divider
                    >
                      <ListItemButton
                        onClick={async () => {
                          await handleSelect(recordResult.record);
                        }}
                      >
                        <ListItemIcon sx={{minWidth: 40}}>
                          <LinkIcon fontSize="small" />
                        </ListItemIcon>
                        <ListItemText
                          primary={recordResult.record.hrid}
                          secondary={recordResult.record.record._id}
                          slotProps={{
                            primary: {
                              variant: 'body2',
                              sx: {
                                ...(isHumanReadableHrid
                                  ? {}
                                  : {fontFamily: 'monospace'}),
                                fontWeight: isHumanReadableHrid
                                  ? 'bold'
                                  : 'normal',
                              },
                            },
                            secondary: {
                              variant: 'caption',
                              // Secondary is always the raw record id, kept
                              // monospace so it reads as an opaque identifier.
                              sx: {fontFamily: 'monospace'},
                            },
                          }}
                        />
                      </ListItemButton>
                    </ListItem>
                  );
                })}

              {/* Load More Button */}
              {hasNextPage && (
                <ListItem disablePadding>
                  <Box sx={{width: '100%', p: 1, textAlign: 'center'}}>
                    <Button
                      size="small"
                      onClick={() => fetchNextPage()}
                      disabled={isFetchingNextPage}
                      startIcon={
                        isFetchingNextPage ? (
                          <CircularProgress size={16} />
                        ) : null
                      }
                    >
                      {isFetchingNextPage ? 'Loading...' : 'Load More'}
                    </Button>
                  </Box>
                </ListItem>
              )}
            </List>
          </Paper>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>Cancel</Button>
      </DialogActions>
    </Dialog>
  );
};

// ============================================================================
// Preview Component (for form designer)
// ============================================================================

const RelatedRecordFieldPreview = (
  props: BaseFieldParameters & FormFieldContextProps
) => {
  const typedProps = props as FullRelatedRecordFieldProps;
  const relatedRecordTypeLabel = typedProps.related_type ?? 'Record';

  return (
    <FieldWrapper
      heading={props.label}
      required={props.required}
      subheading={props.helperText}
      advancedHelperText={props.advancedHelperText}
      errors={[]}
    >
      <div style={{display: 'flex', gap: 8, marginBottom: 16}}>
        <Button
          variant="outlined"
          size="small"
          disabled
          startIcon={<AddIcon />}
        >
          Add new {relatedRecordTypeLabel}
        </Button>

        {typedProps.allowLinkToExisting && (
          <Button
            variant="outlined"
            size="small"
            disabled
            startIcon={<LinkIcon />}
          >
            Link Existing
          </Button>
        )}
      </div>
    </FieldWrapper>
  );
};

// ============================================================================
// Main Field Component
// ============================================================================

// Editor mode: wires create / link / list / detach / delete to the data engine
// and form state.
const FullRelatedRecordField = (props: FullRelatedRecordFieldProps) => {
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [actionMenu, setActionMenu] = useState<{
    anchorEl: HTMLElement;
    link: FieldValueEntry;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FieldValueEntry | null>(
    null
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  const queryClient = useQueryClient();
  const taskStore = useBackgroundTaskStore();

  // Route changes are blocked while a photo/file is still writing to PouchDB.
  // Creating a related record would persist the child but never navigate, so
  // refuse the action until the attachment save finishes.
  const isAttachmentSaving = props.config.attachmentSaving?.isSaving() === true;

  // Field value may be a single link object or an array when `multiple` is
  // true; normalize for mapping.
  const rawValue = props.state.value?.data || undefined;

  const value = useMemo(
    () => relatedFieldValueSchema.safeParse(rawValue).data,
    [rawValue]
  );

  const normalizedLinks = useMemo(
    () => (value ? relatedRecordAvpEntries(value) : []),
    [value]
  );

  // Display label for record type
  const relatedRecordTypeLabel = useMemo(() => {
    return (
      props.config.dataEngine().uiSpec.viewsets[props.related_type]?.label ??
      props.related_type
    );
  }, [props.related_type]);

  // Mutation for creating a new related record
  const {
    mutate: createNewRecord,
    isPending: isCreating,
    isError: isCreateError,
    error: createError,
  } = useMutation({
    mutationFn: async () => {
      if (props.config.attachmentSaving?.isSaving()) {
        throw new Error(
          'Wait for photos to finish saving before creating a new record.'
        );
      }

      // The engine derives the related form, the relation and its vocab pair
      // from this field, and writes the new row's own edge.
      const res = await props.config.dataEngine().form.createRelatedRecord({
        parentRecordId: props.config.recordId,
        parentFieldId: props.fieldId,
        createdBy: props.config.user,
        // The stored blob, not the parsed `value`: an entry the schema refuses
        // still occupies a single-link field, and the create must not drop it.
        parentFieldValue: rawValue,
      });

      // The parent's side goes through the open form, not a revision: a
      // revision written under it would be lost to the commit below.
      props.setFieldData(res.linked as RelatedFieldValue);

      // Persist the parent form so the new link is saved before we navigate
      // away.
      await props.config.trigger.commit();
      return res;
    },
    mutationKey: [
      'create-related-record',
      props.fieldId,
      props.config.recordId,
    ],
    onSuccess: res => {
      props.config.navigation.toRecord({
        recordId: res.record._id,
        mode: 'new',
        addNavigationEntry: {
          fieldId: props.fieldId,
          // persist the current record mode
          parentMode: props.config.recordMode,
          recordId: props.config.recordId,
          relationType:
            props.relation_type === 'faims-core::Child' ? 'parent' : 'linked',
          explorationType: 'created-new-child',
        },
      });
    },
    networkMode: 'always',
    gcTime: 0,
  });

  const [linkError, setLinkError] = useState<string | undefined>(undefined);

  // One query per linked id (order matches `normalizedLinks`) for list display
  // and permission checks.
  const relatedRecordQueries = useQueries({
    queries: normalizedLinks.map(({record_id}) => ({
      queryKey: [...RELATED_HYDRATION_QUERY_KEY, record_id],
      queryFn: async () => {
        const record = await props.config
          .dataEngine()
          .hydrated.getHydratedRecord({
            recordId: record_id,
            config: {conflictBehaviour: 'pickLast'},
          });

        return record ?? undefined;
      },
      networkMode: 'always',
      staleTime: 0,
      refetchOnMount: true,
    })),
  });

  const handleLinkExisting = async (record: HydratedRecord) => {
    setLinkError(undefined);
    const engine = props.config.dataEngine();
    const targetRecordId = record.record._id;
    // The engine judges whether a dead link still holds a single-link field,
    // as it does on create, so the two paths cannot disagree.
    const deletedTargetIds = props.multiple
      ? undefined
      : await engine.form.deletedLinkTargets(normalizedLinks);
    // One writer at a time: a background task may be saving to the target, and
    // may have moved it on from the revision that was listed.
    await taskStore.runExclusiveForRecord(targetRecordId, async () => {
      const target = await engine.hydrated.getHydratedRecord({
        recordId: targetRecordId,
        config: {conflictBehaviour: 'pickLast'},
      });
      // Both halves come from one place, so a caller outside a form derives the
      // same link this field does.
      const {fieldValue, relationship} = relatedLinkWrites({
        fieldId: props.fieldId,
        relationType: props.relation_type,
        parentRecordId: props.config.recordId,
        targetRecordId,
        // The stored blob, not the parsed links, matching the create path above:
        // a value the schema refuses still occupies a single-link field.
        currentFieldValue: rawValue,
        targetRelationship: target.revision.relationship,
        // Matches how detaching writes it back: an array while the field takes
        // many, a bare entry while it takes one.
        isMultiple: props.multiple,
        deletedTargetIds,
      });

      // The field value is form state; the target's revision is not.
      props.setFieldData(fieldValue);
      await engine.hydrated.updateRevision(
        {...target.revision, relationship},
        {bumpRevisionUpdatedAt: true, bumpRecordUpdatedAt: true}
      );
    });
    // Commit, as creating and detaching both do: the target already points back,
    // so leaving the parent's half in debounced form state is a half link for as
    // long as the operator stays on the form.
    await props.config.trigger.commit();
  };

  /** Link, reporting a refusal where the operator can read it. */
  const linkExisting = async (record: HydratedRecord) => {
    try {
      await handleLinkExisting(record);
    } catch (error) {
      setLinkError(
        error instanceof Error
          ? error.message
          : 'An error occurred linking the record'
      );
    }
  };

  // Navigates to an existing link
  const handleLinkClick = (recordId: string) => {
    props.config.navigation.toRecord({
      recordId: recordId,
      mode: props.config.recordMode,
      addNavigationEntry: {
        fieldId: props.fieldId,
        parentMode: props.config.recordMode,
        recordId: props.config.recordId,
        relationType:
          props.relation_type === 'faims-core::Child' ? 'parent' : 'linked',
        explorationType: 'visited',
      },
    });
  };

  // Remove this field’s link from the peer’s `linked` array (detach is only
  // offered for Linked; see menu below).
  const handleDetachLink = async (link: FieldValueEntry) => {
    const engine = props.config.dataEngine();
    // One writer at a time: a background task may be saving to the peer
    const isDetached = await taskStore.runExclusiveForRecord(
      link.record_id,
      async () => {
        const peer = await engine.hydrated.getHydratedRecord({
          recordId: link.record_id,
          config: {conflictBehaviour: 'pickLast'},
        });
        if (
          !canEditProjectRecord({
            decodedToken: props.config.decodedToken,
            projectId: props.config.projectId,
            recordCreatedBy: peer.record.createdBy,
            actingUserId: props.config.user,
          })
        ) {
          return false;
        }
        const rel = peer.revision.relationship;
        const linked = rel?.linked ?? [];
        const newLinked = linked.filter(
          inst =>
            !(
              inst.recordId === props.config.recordId &&
              inst.fieldId === props.fieldId
            )
        );
        await engine.hydrated.updateRevision(
          {
            ...peer.revision,
            relationship: {
              ...(rel ?? {}),
              linked: newLinked,
            },
          },
          {bumpRevisionUpdatedAt: true, bumpRecordUpdatedAt: true}
        );
        return true;
      }
    );
    if (!isDetached) return;
    const remaining = normalizedLinks.filter(
      l => l.record_id !== link.record_id
    );
    const next: RelatedFieldValue | undefined =
      remaining.length === 0
        ? undefined
        : props.multiple
          ? remaining
          : remaining[0];
    props.setFieldData(next as RelatedFieldValue);
    await props.config.trigger.commit();
    await queryClient.invalidateQueries({
      queryKey: RELATED_HYDRATION_QUERY_KEY,
    });
  };

  // Delete the linked record entirely (same as deleting from that record’s page).
  const handleConfirmDeleteRelated = async () => {
    if (!deleteTarget) return;
    setDeleteError(null);
    setDeletePending(true);
    try {
      const engine = props.config.dataEngine();
      const peer = await engine.hydrated.getHydratedRecord({
        recordId: deleteTarget.record_id,
        config: {conflictBehaviour: 'pickLast'},
      });
      if (
        !canDeleteProjectRecord({
          decodedToken: props.config.decodedToken,
          projectId: props.config.projectId,
          recordCreatedBy: peer.record.createdBy,
          actingUserId: props.config.user,
        })
      ) {
        setDeleteError('You do not have permission to delete this record.');
        return;
      }
      await engine.deleteRecord({
        recordId: deleteTarget.record_id,
        baseRevisionId: peer.revision._id,
        userId: props.config.user,
      });
      await queryClient.invalidateQueries({
        queryKey: RELATED_HYDRATION_QUERY_KEY,
      });
      setDeleteTarget(null);
    } catch (e) {
      setDeleteError(
        e instanceof Error ? e.message : 'Could not delete this record.'
      );
    } finally {
      setDeletePending(false);
    }
  };

  const deleteTargetIndex =
    deleteTarget === null
      ? -1
      : normalizedLinks.findIndex(l => l.record_id === deleteTarget.record_id);
  const deleteTargetHydrated =
    deleteTargetIndex >= 0
      ? relatedRecordQueries[deleteTargetIndex]?.data
      : undefined;
  /** HR ID of the linked record being deleted (not the parent form record). */
  const deleteTargetHrid =
    deleteTargetHydrated?.hrid ?? deleteTarget?.record_id ?? '';

  // Extract already-linked record IDs for filtering
  const linkedRecordIds = useMemo(
    () => normalizedLinks.map(link => link.record_id),
    [normalizedLinks]
  );

  const visibleRelatedLinkCount = relatedRecordQueries.reduce((n, q) => {
    const d = q.data;
    if (!d || d.record.deleted || d.revision.deleted) {
      return n;
    }
    return n + 1;
  }, 0);
  /** Show list UI only when there is something to show (incl. loading/errors), not when every link is deleted. */
  const hasRelatedListContent =
    relatedRecordQueries.some(q => q.isPending || q.isError) ||
    visibleRelatedLinkCount > 0;

  // Kebab menu: only when the user may delete the peer and/or detach (Linked +
  // edit peer).
  const linkHasDestructiveActions = (index: number): boolean => {
    const d = relatedRecordQueries[index]?.data;
    if (!d || d.record.deleted || d.revision.deleted) {
      return false;
    }
    const {decodedToken, projectId, user} = props.config;
    const createdBy = d.record.createdBy;
    const canDel = canDeleteProjectRecord({
      decodedToken,
      projectId,
      recordCreatedBy: createdBy,
      actingUserId: user,
    });
    const canEditPeer = canEditProjectRecord({
      decodedToken,
      projectId,
      recordCreatedBy: createdBy,
      actingUserId: user,
    });
    const canDetach =
      props.relation_type === 'faims-core::Linked' && canEditPeer;
    return canDel || canDetach;
  };

  // Resolve the open menu’s row to hydrated data for permission-gated menu
  // items.
  const menuPeerIndex =
    actionMenu === null
      ? -1
      : normalizedLinks.findIndex(
          l => l.record_id === actionMenu.link.record_id
        );
  const menuPeerRecord =
    menuPeerIndex >= 0 ? relatedRecordQueries[menuPeerIndex]?.data : undefined;

  return (
    <>
      {/* Error Alert for Creation */}
      {isCreateError && (
        <Alert severity="error" sx={{mb: 2}}>
          {createError instanceof Error
            ? createError.message
            : 'An error occurred creating the record'}
        </Alert>
      )}

      {linkError !== undefined && (
        <Alert severity="error" sx={{mb: 2}}>
          {linkError}
        </Alert>
      )}

      {/* Action Buttons */}
      <div style={{display: 'flex', gap: 8, marginBottom: 16}}>
        <Tooltip
          title={
            isAttachmentSaving
              ? 'Wait for photos to finish saving before creating a new record.'
              : ''
          }
        >
          <span>
            <Button
              variant="outlined"
              size="small"
              onClick={() => createNewRecord()}
              disabled={isCreating || isAttachmentSaving}
              startIcon={
                isCreating || isAttachmentSaving ? (
                  <CircularProgress size={20} color="inherit" />
                ) : (
                  <AddIcon />
                )
              }
            >
              {isCreating ? 'Creating...' : 'Add new ' + relatedRecordTypeLabel}
            </Button>
          </span>
        </Tooltip>

        {props.allowLinkToExisting && (
          <Button
            variant="outlined"
            size="small"
            onClick={() => setLinkDialogOpen(true)}
            startIcon={<LinkIcon />}
          >
            Link Existing
          </Button>
        )}
      </div>

      {/* Link Existing Dialog */}
      {props.allowLinkToExisting && (
        <LinkExistingDialog
          open={linkDialogOpen}
          currentRecordId={props.config.recordId}
          onClose={() => setLinkDialogOpen(false)}
          onSelect={linkExisting}
          config={props.config}
          relatedType={props.related_type}
          relationType={props.relation_type}
          excludedRecordIds={linkedRecordIds}
        />
      )}

      {/* Linked records list (omit when empty or all linked rows are deleted) */}
      {normalizedLinks.length > 0 && hasRelatedListContent && (
        <Paper variant="outlined">
          <List dense disablePadding>
            {normalizedLinks.map((link, index) => (
              <RelatedRecordListItem
                key={link.record_id}
                link={link}
                queryResult={relatedRecordQueries[index]}
                onNavigate={handleLinkClick}
                onOpenActionsMenu={
                  linkHasDestructiveActions(index)
                    ? (anchorEl, l) => setActionMenu({anchorEl, link: l})
                    : undefined
                }
              />
            ))}
          </List>
        </Paper>
      )}

      <Menu
        anchorEl={actionMenu?.anchorEl ?? null}
        open={Boolean(actionMenu)}
        onClose={() => setActionMenu(null)}
      >
        {props.relation_type === 'faims-core::Linked' &&
          menuPeerRecord &&
          canEditProjectRecord({
            decodedToken: props.config.decodedToken,
            projectId: props.config.projectId,
            recordCreatedBy: menuPeerRecord.record.createdBy,
            actingUserId: props.config.user,
          }) && (
            <MenuItem
              onClick={() => {
                const target = actionMenu?.link;
                setActionMenu(null);
                if (target) void handleDetachLink(target);
              }}
            >
              Detach link
            </MenuItem>
          )}
        {menuPeerRecord &&
          canDeleteProjectRecord({
            decodedToken: props.config.decodedToken,
            projectId: props.config.projectId,
            recordCreatedBy: menuPeerRecord.record.createdBy,
            actingUserId: props.config.user,
          }) && (
            <MenuItem
              onClick={() => {
                if (actionMenu) {
                  setDeleteTarget(actionMenu.link);
                }
                setActionMenu(null);
              }}
            >
              Delete record…
            </MenuItem>
          )}
      </Menu>

      <RecordDeleteConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (deletePending) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        recordHrid={deleteTargetHrid}
        onConfirm={() => void handleConfirmDeleteRelated()}
        errorMessage={deleteError}
        confirmLoading={deletePending}
      />
    </>
  );
};

// Entry: preview uses static placeholders; runtime wraps the editor in
// FieldWrapper + validation errors.
const RelatedRecordField = (
  props: BaseFieldParameters & FormFieldContextProps
) => {
  if (props.config.mode === 'preview') {
    return <RelatedRecordFieldPreview {...props} />;
  } else {
    return (
      <FieldWrapper
        heading={props.label}
        required={props.required}
        subheading={props.helperText}
        advancedHelperText={props.advancedHelperText}
        errors={props.state.meta.errors as unknown as string[]}
      >
        <FullRelatedRecordField {...(props as FullRelatedRecordFieldProps)} />
      </FieldWrapper>
    );
  }
};

// Validation: required fields need at least one link; optional fields allow
// empty/absent values.
const valueSchemaFunction = (props: RelatedRecordFieldProps) => {
  const present = schemaWithAbsent(null, relatedFieldValueSchema.nullable());
  if (props.required) {
    return present.refine(
      val => {
        if (Array.isArray(val)) {
          return val.length > 0;
        }
        return !!val;
      },
      {message: 'At least one related record is required.'}
    );
  }
  return present;
};

export const relatedRecordFieldSpec: FieldInfo = {
  namespace: 'faims-custom',
  name: 'RelatedRecordSelector',
  returns: 'faims-core::Relationship',
  component: RelatedRecordField,
  fieldPropsSchema: relatedRecordPropsSchema,
  fieldDataSchemaFunction: valueSchemaFunction,
  view: {
    component: RelatedRecordRenderer,
    config: {},
    attributes: {singleColumn: true},
  },
  excludeFromParentDisplay: true,
};
