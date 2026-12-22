// SPDX-License-Identifier: Apache-2.0
import {
  AvpUpdateMode,
  attachmentSaveTrace,
  currentlyVisibleMap,
  FormDataEntry,
  getFormLabel,
  getRelatedRecordFields,
  HydratedRecordDocument,
  ValuesObject,
} from '@faims3/data-model';
import CheckIcon from '@mui/icons-material/Check';
import {
  Alert,
  Box,
  CircularProgress,
  Grid,
  Snackbar,
  Stack,
  Typography,
} from '@mui/material';
import {ConfirmDialog} from '../../components/ConfirmDialog';
import {
  BackgroundTaskSnapshot,
  ScopeBoundaryDialog,
  useBackgroundTaskStore,
} from '../../backgroundTasks';
import {useForm} from '@tanstack/react-form';
import {debounce, DebouncedFunc} from 'lodash';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {logError, logInfo, logWarn} from '../../logging';
import {
  formDataExtractor,
  isBlockedAttachmentContentType,
  isBlockedAttachmentSource,
} from '../../utils';
import {completion, getFieldId} from '../utils';
import {
  collectFieldErrorMessages,
  CompiledFormSchema,
  FormValidation,
} from '../../validationModule';
import {ConditionValuesContext, FaimsForm, FaimsFormData} from '../types';
import {LiveFormProgress} from './components/FormProgress';
import {FormManager} from './FormManager';
import {
  NavigationButtonsDisplay,
  useNavigationDataPreparation,
  useNavigationLogic,
} from './navigation';
import {FormBreadcrumbs} from './navigation/NavigationBreadcrumbs';
import {onChangeDerivedFields} from './derivedFields';
import {
  buildConditionValues,
  resolveParentValues,
  resolveRelatedValues,
  linkedRecordId,
  getRecordContextFromRecord,
  RecordContext,
} from '@faims3/data-model';
import {
  FieldVisibilityMap,
  FormNavigationContext,
  FullFormConfig,
  FullFormManagerConfig,
} from './types';
import {initializeAutoIncrementFields} from './utils/autoIncrementInitializer';

// ============================================================================
// Constants
// ============================================================================

/**
 * Debounce time for form syncs to prevent excessive updates to the backend.
 * Changes are batched and saved after this delay (in milliseconds).
 */
const FORM_SYNC_DEBOUNCE_MS = 1000;
/** Local Pouch writes should succeed; cap retries then show an error. */
const FLUSH_SAVE_MAX_FAILED_ATTEMPTS = 3;

/** Shorter debounce for responsive UI feedback */
const VISIBILITY_DEBOUNCE_MS = 150;

// ============================================================================
// Types
// ============================================================================

export type ValidationMode = 'FULL' | 'ONLY_TOUCHED';

export interface EditableFormManagerProps {
  /** The record ID being edited */
  recordId: string;
  /** The currently active user */
  activeUser: string;
  /** The initial data to load into the form */
  initialData?: FaimsFormData;
  /** The existing record - this helps build contextual infills */
  existingRecord: HydratedRecordDocument;
  /** The notebook's custom metadata, referenced as _METADATA.<key> */
  metadataValues?: Record<string, string>;
  /** The initial revision ID to work on */
  revisionId: string;
  /** The form we are editing */
  formId: string;
  /** Update mode - determines revision creation behavior */
  mode: AvpUpdateMode;
  /** Full configuration with data engine access */
  config: FullFormConfig;
  /** Information about the navigational context */
  navigationContext: FormNavigationContext;
  /** Called when the form is ready, providing access to form controls */
  onReady?: (handle: EditableFormManagerHandle) => void;
  /** Insertable heading slot */
  headingSlot?: React.ReactNode;
  /** Human-readable record label (HRID) for background task chrome */
  recordLabel?: string;
  /** Adopted working revision ID when returning to a record with detached tasks */
  initialWorkingRevisionId?: string;
  /** Whether the adopted working revision was already created this session */
  initialEdited?: boolean;
  /** Enable debug logging for save operations */
  debugMode?: boolean;
}

export interface EditableFormManagerHandle {
  flushSave: () => Promise<void>;
  hasPendingChanges: () => boolean;
  /** True while any attachment is in-memory and being stored to PouchDB */
  isAttachmentSaving: () => boolean;
}

// ============================================================================
// Component
// ============================================================================

export const EditableFormManager: React.FC<
  EditableFormManagerProps
> = props => {
  const {debugMode = false, onReady} = props;

  // ---------------------------------------------------------------------------
  // Error State
  // ---------------------------------------------------------------------------
  const [errorOpen, setErrorOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const handleError = useCallback((message: string) => {
    setErrorMessage(message);
    setErrorOpen(true);
  }, []);

  // ---------------------------------------------------------------------------
  // Revision & Edit State
  // ---------------------------------------------------------------------------
  const [edited, setEdited] = useState(props.initialEdited ?? false);
  const [workingRevisionId, setWorkingRevisionId] = useState(
    props.initialWorkingRevisionId ?? props.revisionId
  );
  const editedRef = useRef(edited);
  const workingRevisionIdRef = useRef(workingRevisionId);
  editedRef.current = edited;
  workingRevisionIdRef.current = workingRevisionId;
  /** Shared by overlapping addAttachment calls so parallel photo saves do not create two revisions. */
  const ensureWorkingRevisionInFlightRef = useRef<Promise<string> | null>(null);
  const autoIncrementInitializedRef = useRef(false);

  const validationMode: ValidationMode =
    props.mode === 'new' ? 'ONLY_TOUCHED' : 'FULL';

  // ---------------------------------------------------------------------------
  // Data Engine
  // ---------------------------------------------------------------------------
  const dataEngine = useMemo(
    () => props.config.dataEngine(),
    [props.config.dataEngine]
  );

  // ---------------------------------------------------------------------------
  // Parent Values (for {{_PARENT.Field-ID}} templates and {_PARENT.Field-ID}
  // expressions). Resolved once at mount; recompute fires on arrival so
  // parent-only derived fields fill without waiting for user input.
  // ---------------------------------------------------------------------------
  const parentValuesRef = useRef<ValuesObject | null>(null);
  // Values of records linked through single-link Related Records fields, keyed
  // by field ID. Re-resolved whenever a link changes (see the effect below).
  const relatedValuesRef = useRef<Record<string, ValuesObject>>({});

  const buildContext = useCallback(
    (): RecordContext => ({
      ...getRecordContextFromRecord({record: props.existingRecord}),
      parentValues: parentValuesRef.current ?? undefined,
      relatedValues: relatedValuesRef.current,
      metadataValues: props.metadataValues,
    }),
    [props.existingRecord, props.metadataValues]
  );

  // ---------------------------------------------------------------------------
  // Visibility Tracking
  // ---------------------------------------------------------------------------
  const [visibleMap, setVisibleMap] = useState<FieldVisibilityMap>(
    currentlyVisibleMap({
      values: buildConditionValues({
        values: formDataExtractor({fullData: props.initialData ?? {}}),
        context: buildContext(),
      }),
      uiSpec: dataEngine.uiSpec,
      viewsetId: props.formId,
    })
  );
  // Same bag currentlyVisibleMap already uses, kept in state because option
  // conditions need the values — visibleMap is only field/section hide-show.
  const [conditionValues, setConditionValues] = useState(() =>
    buildConditionValues({
      values: formDataExtractor({fullData: props.initialData ?? {}}),
      context: buildContext(),
    })
  );

  const validationSchema = useRef<CompiledFormSchema>(
    FormValidation.compileFormSchema({
      uiSpec: dataEngine.uiSpec,
      formId: props.formId,
      config: {visibleBehaviour: 'include'},
    })
  );

  // ---------------------------------------------------------------------------
  // Save State Tracking
  // ---------------------------------------------------------------------------
  const pendingValuesRef = useRef(false);
  const isSavingRef = useRef(false);
  /** True after a successful content save this session — flush then stamps the record. */
  const contentSavedThisSessionRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  /** Drives save-status UI; refs alone do not trigger re-renders. */
  const [hasPendingSave, setHasPendingSave] = useState(false);

  // ---------------------------------------------------------------------------
  // Revision Management
  // ---------------------------------------------------------------------------
  const ensureWorkingRevision = useCallback(async (): Promise<string> => {
    if (ensureWorkingRevisionInFlightRef.current) {
      return ensureWorkingRevisionInFlightRef.current;
    }

    const run = (async () => {
      const wasEdited = editedRef.current;
      let relevantRevisionId = workingRevisionIdRef.current;

      attachmentSaveTrace('ensureWorkingRevision:start', {
        edited: wasEdited,
        workingRevisionId: relevantRevisionId,
        mode: props.mode,
        recordId: props.recordId,
      });

      if (!wasEdited && props.mode === 'parent') {
        try {
          attachmentSaveTrace('ensureWorkingRevision:before-createRevision', {
            recordId: props.recordId,
            revisionId: relevantRevisionId,
          });
          const newRevision = await dataEngine.form.createRevision({
            recordId: props.recordId,
            revisionId: relevantRevisionId,
            createdBy: props.activeUser,
          });
          workingRevisionIdRef.current = newRevision._id;
          setWorkingRevisionId(newRevision._id);
          relevantRevisionId = newRevision._id;
          attachmentSaveTrace('ensureWorkingRevision:after-createRevision', {
            newRevisionId: newRevision._id,
          });
        } catch (error) {
          attachmentSaveTrace('ensureWorkingRevision:createRevision-error', {
            error: String(error),
          });
          logError(new Error('Failed to create revision:'), {error});
          throw error;
        }
      }

      if (!wasEdited) {
        editedRef.current = true;
        setEdited(true);
      }

      attachmentSaveTrace('ensureWorkingRevision:complete', {
        revisionId: relevantRevisionId,
      });
      return relevantRevisionId;
    })();

    ensureWorkingRevisionInFlightRef.current = run;
    try {
      return await run;
    } finally {
      ensureWorkingRevisionInFlightRef.current = null;
    }
  }, [props.mode, props.recordId, props.activeUser, dataEngine]);

  // ---------------------------------------------------------------------------
  // Visibility Updates
  // ---------------------------------------------------------------------------
  const updateVisibility = useCallback(() => {
    const values = buildConditionValues({
      values: formDataExtractor({fullData: form.state.values}),
      context: buildContext(),
    });
    // Publish both: field/section visibility, and the live bag for option filters.
    setConditionValues(values);
    setVisibleMap(
      currentlyVisibleMap({
        values,
        uiSpec: dataEngine.uiSpec,
        viewsetId: props.formId,
      })
    );
  }, [dataEngine.uiSpec, props.formId, buildContext]);

  const debouncedUpdateVisibility = useMemo(
    () => debounce(updateVisibility, VISIBILITY_DEBOUNCE_MS),
    [updateVisibility]
  );

  useEffect(() => {
    return () => debouncedUpdateVisibility.cancel();
  }, [debouncedUpdateVisibility]);

  // ---------------------------------------------------------------------------
  // Save Implementation
  // ---------------------------------------------------------------------------
  const performSave = useCallback(async (): Promise<boolean> => {
    attachmentSaveTrace('performSave:start', {
      pendingValues: pendingValuesRef.current,
      isSaving: isSavingRef.current,
    });
    if (debugMode) {
      logInfo('[EditableFormManager] performSave called');
    }

    isSavingRef.current = true;
    setIsSaving(true);
    // Clear pending at the start so an onChange during this save can re-raise
    // it. Clearing at the end would drop a location (or other) edit that
    // landed while the previous snapshot was being written.
    pendingValuesRef.current = false;
    setHasPendingSave(false);

    try {
      const revisionToUpdate = await ensureWorkingRevision();

      onChangeDerivedFields({
        form: form as FaimsForm,
        formId: props.formId,
        uiSpec: dataEngine.uiSpec,
        runListeners: false,
        context: buildContext(),
      });

      attachmentSaveTrace('performSave:before-updateRevision', {
        revisionId: revisionToUpdate,
        recordId: props.recordId,
      });
      await dataEngine.form.updateRevision({
        revisionId: revisionToUpdate,
        recordId: props.recordId,
        updatedBy: props.activeUser,
        update: form.state.values ?? {},
        mode: props.mode,
        bumpRevisionUpdatedAt: true,
      });

      contentSavedThisSessionRef.current = true;
      attachmentSaveTrace('performSave:complete', {
        revisionId: revisionToUpdate,
      });
      return true;
    } catch (error) {
      pendingValuesRef.current = true;
      setHasPendingSave(true);
      attachmentSaveTrace('performSave:error', {error: String(error)});
      logError(new Error('Failed to update revision:'), {error});
      return false;
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
      attachmentSaveTrace('performSave:finally', {
        pendingValues: pendingValuesRef.current,
      });
    }
  }, [
    debugMode,
    ensureWorkingRevision,
    props.recordId,
    props.activeUser,
    props.mode,
    props.formId,
    props.existingRecord,
    dataEngine,
    buildContext,
  ]);

  const performSaveRef = useRef(performSave);
  useEffect(() => {
    performSaveRef.current = performSave;
  }, [performSave]);

  // ---------------------------------------------------------------------------
  // Debounced Save
  // ---------------------------------------------------------------------------
  const debouncedSaveRef = useRef<DebouncedFunc<() => Promise<void>> | null>(
    null
  );

  const debouncedSave = useMemo(() => {
    if (debouncedSaveRef.current) {
      debouncedSaveRef.current.cancel();
    }

    const debouncedFn = debounce(async () => {
      await performSaveRef.current();
    }, FORM_SYNC_DEBOUNCE_MS);

    debouncedSaveRef.current = debouncedFn;
    return debouncedFn;
  }, [debugMode]);

  useEffect(() => {
    return () => debouncedSave.cancel();
  }, [debouncedSave, debugMode]);

  // ---------------------------------------------------------------------------
  // Change Handler
  // ---------------------------------------------------------------------------
  const onChange = useCallback(() => {
    pendingValuesRef.current = true;
    setHasPendingSave(true);
    debouncedUpdateVisibility();
    debouncedSave();
  }, [debouncedSave, debouncedUpdateVisibility]);

  // ---------------------------------------------------------------------------
  // Flush Save
  // ---------------------------------------------------------------------------
  const flushSave = useCallback(async (): Promise<void> => {
    attachmentSaveTrace('flushSave:start', {
      pendingValues: pendingValuesRef.current,
      isSaving: isSavingRef.current,
    });
    if (debugMode) {
      logInfo('[EditableFormManager] flushSave called');
    }

    debouncedSave.cancel();

    // Drain an in-flight autosave first so we can then write the latest
    // in-memory values (a later location pin can arrive mid-save).
    let waitIterations = 0;
    while (isSavingRef.current) {
      waitIterations += 1;
      if (waitIterations === 1 || waitIterations % 20 === 0) {
        attachmentSaveTrace('flushSave:waiting-for-isSavingRef', {
          waitIterations,
        });
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    // Finish / nav must persist current form state when this session edited.
    // `pending` alone is not enough: an overlapping save used to clear it
    // after a newer location change was already in memory.
    const shouldWriteCurrentValues =
      pendingValuesRef.current || edited || contentSavedThisSessionRef.current;
    let failedSaves = 0;
    const saveOrCountFailure = async () => {
      const ok = await performSaveRef.current();
      if (!ok) failedSaves += 1;
      return ok;
    };

    if (shouldWriteCurrentValues) {
      attachmentSaveTrace('flushSave:awaiting-performSave', {
        pendingValues: pendingValuesRef.current,
        edited,
      });
      await saveOrCountFailure();
    }

    while (pendingValuesRef.current || isSavingRef.current) {
      if (failedSaves >= FLUSH_SAVE_MAX_FAILED_ATTEMPTS) {
        handleError(
          'Could not save this record. Please try again. If this keeps happening, contact support.'
        );
        throw new Error(
          `flushSave: local save failed after ${failedSaves} attempts`
        );
      }
      waitIterations += 1;
      if (pendingValuesRef.current && !isSavingRef.current) {
        attachmentSaveTrace('flushSave:draining-pending-after-save');
        await saveOrCountFailure();
        continue;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    // Stamp record + revision on flush (nav / Finish) when this session wrote
    // data, or when persisted AVP/revision times are already ahead of the
    // current stamps. On conflict, stamp uses the head with the latest
    // updatedAt rather than throwing.
    try {
      await dataEngine.form.stampUpdatedAtIfNewer({
        recordId: props.recordId,
        force: contentSavedThisSessionRef.current,
      });
      contentSavedThisSessionRef.current = false;
    } catch (error) {
      logError(new Error('Failed to stamp updatedAt on flush:'), {error});
      handleError(
        'Saved the record but could not update its timestamp. Please try again.'
      );
      throw error instanceof Error
        ? error
        : new Error('Failed to stamp updatedAt on flush');
    }
    attachmentSaveTrace('flushSave:complete', {waitIterations});
  }, [
    debouncedSave,
    debugMode,
    dataEngine,
    props.recordId,
    edited,
    handleError,
  ]);

  const hasPendingChanges = useCallback((): boolean => {
    return pendingValuesRef.current || isSavingRef.current;
  }, []);

  // ---------------------------------------------------------------------------
  // Form Validation
  // ---------------------------------------------------------------------------
  const validationFunction = useCallback(
    (value: FaimsFormData) => {
      const data = formDataExtractor({fullData: value});

      validationSchema.current = FormValidation.recompileFormSchema({
        existingSchema: validationSchema.current,
        formId: props.formId,
        uiSpec: dataEngine.uiSpec,
        // Merge parent/related values so visibility-aware recompilation
        // sees conditions on them.
        data: buildConditionValues({values: data, context: buildContext()}),
        config: {visibleBehaviour: 'ignore'},
      });

      let schema = validationSchema.current.schema;

      if (validationMode === 'ONLY_TOUCHED') {
        const touchedFields: string[] = [];
        for (const [k, meta] of Object.entries(form.state.fieldMeta)) {
          if (meta && meta.isTouched) {
            touchedFields.push(k);
          }
        }
        schema = FormValidation.filterCompiledSchema({
          compiledSchema: validationSchema.current,
          fieldIds: touchedFields,
        }).schema;
      }

      const res = schema.safeParse(data);

      if (!res.success) {
        return {fields: collectFieldErrorMessages(res.error.issues)};
      }
    },
    [validationMode, props.formId, dataEngine.uiSpec]
  );

  // ---------------------------------------------------------------------------
  // Attachment saving state (blocks section navigation until photo/file is in PouchDB)
  // Tracks counts per fieldId so multiple parallel saves are handled correctly.
  // ---------------------------------------------------------------------------
  const [attachmentSavingCounts, setAttachmentSavingCounts] = useState<
    Map<string, number>
  >(new Map());

  const setAttachmentSaving = useCallback(
    (fieldId: string, saving: boolean) => {
      setAttachmentSavingCounts(prev => {
        const next = new Map(prev);
        const current = next.get(fieldId) ?? 0;
        const updated = saving ? current + 1 : Math.max(0, current - 1);

        if (updated > 0) {
          next.set(fieldId, updated);
        } else {
          next.delete(fieldId);
        }

        attachmentSaveTrace('setAttachmentSaving', {
          fieldId,
          saving,
          previousCount: current,
          updatedCount: updated,
          activeFields: [...next.keys()],
        });

        return next;
      });
    },
    []
  );

  // ---------------------------------------------------------------------------
  // Expose Handle to Parent
  // ---------------------------------------------------------------------------
  useEffect(() => {
    onReady?.({
      flushSave,
      hasPendingChanges,
      isAttachmentSaving: () => attachmentSavingCounts.size > 0,
    });
  }, [onReady, flushSave, hasPendingChanges, attachmentSavingCounts.size]);

  // ---------------------------------------------------------------------------
  // Form Instance
  // ---------------------------------------------------------------------------
  const form = useForm({
    defaultValues: props.initialData,
    listeners: {onChange},
    validators: {
      onMount: ({value}) => validationFunction(value),
      onChange: ({value}) => validationFunction(value),
    },
  });

  // Resolve parent values once at mount, then recompute derived fields so a
  // template or expression referencing only parent fields fills immediately.
  useEffect(() => {
    let cancelled = false;
    resolveParentValues({
      engine: dataEngine,
      recordId: props.recordId,
      formId: props.formId,
    }).then(values => {
      if (cancelled || values === null) return;
      parentValuesRef.current = values;
      const derivedChanged = onChangeDerivedFields({
        form: form as FaimsForm,
        formId: props.formId,
        uiSpec: dataEngine.uiSpec,
        runListeners: false,
        context: buildContext(),
      });
      // The writes above bypass listeners, so the pending-save machinery
      // never sees them - schedule the save explicitly when anything changed.
      if (derivedChanged) {
        pendingValuesRef.current = true;
        setHasPendingSave(true);
        debouncedSave();
      }
      // Conditions may reference parent values directly - refresh visibility
      // now that they are resolved.
      updateVisibility();
    });
    return () => {
      cancelled = true;
    };
    // Mount-only: record and form identity are fixed for a mounted manager.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resolve linked record values at mount and again whenever a single-link
  // Related Records field's link changes, then recompute derived fields and
  // schedule a save if anything changed - the same contract as the parent
  // effect above. Watching a signature of the link IDs keeps this from firing
  // on unrelated edits.
  useEffect(() => {
    const linkFields = [
      ...getRelatedRecordFields({
        uiSpecification: dataEngine.uiSpec,
        formId: props.formId,
      }),
    ]
      .filter(([, info]) => !info.multiple)
      .map(([id]) => id);
    if (linkFields.length === 0) return;

    // Read only the link fields off the store - a full extract here would
    // scale with form size and this runs on every store change.
    const linkValues = (): ValuesObject => {
      const values: ValuesObject = {};
      for (const id of linkFields) {
        values[id] = (
          form.state.values as Record<string, {data?: unknown} | undefined>
        )[id]?.data;
      }
      return values;
    };
    const signatureOf = (values: ValuesObject) =>
      linkFields
        .map(id => `${id}=${linkedRecordId(values[id]) ?? ''}`)
        .join('|');

    let cancelled = false;
    let latest = 0;
    let lastSignature: string | null = null;

    const refresh = () => {
      const values = linkValues();
      const signature = signatureOf(values);
      if (signature === lastSignature) return;
      lastSignature = signature;
      const token = ++latest;
      resolveRelatedValues({
        engine: dataEngine,
        values,
        formId: props.formId,
      }).then(resolved => {
        // Drop stale responses if the link changed again mid-flight.
        if (cancelled || token !== latest) return;
        relatedValuesRef.current = resolved;
        const derivedChanged = onChangeDerivedFields({
          form: form as FaimsForm,
          formId: props.formId,
          uiSpec: dataEngine.uiSpec,
          runListeners: false,
          context: buildContext(),
        });
        if (derivedChanged) {
          pendingValuesRef.current = true;
          setHasPendingSave(true);
          debouncedSave();
        }
      });
    };

    refresh();
    const subscription = form.store.subscribe(refresh);
    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
    // Mount-only, as above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------------------
  // Attachment Handlers
  // ---------------------------------------------------------------------------
  const handleAddAttachment = useCallback(
    async ({
      fieldId,
      blob,
      base64,
      contentType,
      type,
      fileFormat,
    }: {
      fieldId: string;
      blob?: Blob;
      base64?: string;
      contentType: string;
      type: 'photo' | 'file';
      fileFormat: string;
    }) => {
      if (!blob && !base64) {
        throw new Error('Either blob or base64 data must be provided');
      }

      // Single choke point for every field (FileUploader, TakePhoto,
      // AudioRecorder, ...): active content types are never stored, whatever
      // UI produced them. Same type / extension / leading-byte checks as
      // the field UIs; mirrors the CouchDB validate_doc_update list.
      const blocked =
        isBlockedAttachmentContentType(contentType) ||
        (blob !== undefined &&
          (await isBlockedAttachmentSource({
            blob,
            filename: `${type}.${fileFormat}`,
            format: fileFormat,
          })));
      if (blocked) {
        throw new Error(
          `Attachments of type ${contentType} are not allowed (SVG and HTML files cannot be uploaded).`
        );
      }

      attachmentSaveTrace('handleAddAttachment:start', {
        fieldId,
        type,
        fileFormat,
        contentType,
        hasBlob: Boolean(blob),
        blobSize: blob?.size,
        hasBase64: Boolean(base64),
        base64Length: base64?.length,
      });

      const revisionToUse = await ensureWorkingRevision();
      if (!revisionToUse) {
        throw new Error('No working revision available for attachment');
      }

      attachmentSaveTrace('handleAddAttachment:revision-ready', {
        fieldId,
        revisionId: revisionToUse,
      });

      const timestamp = new Date().toISOString();
      const filename = `${type === 'photo' ? 'photo' : 'file'}_${timestamp}.${fileFormat}`;

      let attachmentResult;
      const metadata = {
        attachmentDetails: {filename, contentType},
        recordContext: {
          recordId: props.recordId,
          revisionId: revisionToUse,
          created: timestamp,
          createdBy: props.activeUser,
        },
      };

      if (base64) {
        attachmentSaveTrace('handleAddAttachment:before-storeBase64', {
          fieldId,
        });
        attachmentResult = await props.config
          .attachmentEngine()
          .storeAttachmentFromBase64({base64, metadata});
        attachmentSaveTrace('handleAddAttachment:after-storeBase64', {
          fieldId,
          attachmentId: attachmentResult.identifier.id,
        });
      } else if (blob) {
        attachmentSaveTrace('handleAddAttachment:before-storeBlob', {
          fieldId,
        });
        attachmentResult = await props.config
          .attachmentEngine()
          .storeAttachmentFromBlob({blob, metadata});
        attachmentSaveTrace('handleAddAttachment:after-storeBlob', {
          fieldId,
          attachmentId: attachmentResult.identifier.id,
        });
      } else {
        throw new Error('Either blob or base64 data must be provided');
      }

      const attachmentId = attachmentResult.identifier.id;

      attachmentSaveTrace('handleAddAttachment:before-setFieldValue', {
        fieldId,
        attachmentId,
      });
      // Attachments metadata only — fields own how the id is written into `data`.
      form.setFieldValue(fieldId, (prev: FormDataEntry | undefined) => {
        const state = prev ?? {};
        return {
          ...state,
          attachments: [
            {
              attachmentId,
              filename: attachmentResult.metadata.filename,
              fileType: attachmentResult.metadata.contentType,
            },
            ...(state.attachments ?? []),
          ],
        };
      });
      // The form listener does not fire for a field that is not on screen
      onChange();
      attachmentSaveTrace('handleAddAttachment:complete', {
        fieldId,
        attachmentId,
      });
      return attachmentId;
    },
    [
      ensureWorkingRevision,
      props.config,
      props.recordId,
      props.activeUser,
      form,
      onChange,
    ]
  );

  const handleRemoveAttachment = useCallback(
    async ({
      fieldId,
      attachmentId,
    }: {
      fieldId: string;
      attachmentId: string;
    }) => {
      const revisionToUse = await ensureWorkingRevision();
      if (!revisionToUse) {
        throw new Error('No working revision available for attachment removal');
      }

      form.setFieldValue(fieldId, (prev: FormDataEntry | undefined) => {
        const state = prev ?? {};
        if (!state.attachments) {
          return state;
        }
        return {
          ...state,
          attachments: state.attachments.filter(
            attachment => attachment.attachmentId !== attachmentId
          ),
        };
      });
    },
    [ensureWorkingRevision, form]
  );

  // ---------------------------------------------------------------------------
  // Background Task Session Registration
  // ---------------------------------------------------------------------------
  const taskStore = useBackgroundTaskStore();
  const [navigateToFieldRequest, setNavigateToFieldRequest] = useState<{
    fieldId: string;
    nonce: number;
  } | null>(null);
  const [scopeConfirmTasks, setScopeConfirmTasks] = useState<
    BackgroundTaskSnapshot[]
  >([]);
  const [scopeConfirmBusy, setScopeConfirmBusy] = useState(false);
  const pendingScopeFinishRef = useRef<null | (() => Promise<void>)>(null);

  useEffect(() => {
    const unregister = taskStore.registerFormSession({
      projectId: props.config.projectId,
      recordId: props.recordId,
      formId: props.formId,
      mode: props.mode,
      activeUser: props.activeUser,
      getWorkingRevisionId: () => workingRevisionIdRef.current,
      hasCreatedWorkingRevision: () => editedRef.current,
      ensureWorkingRevision,
      getFieldEntry: fieldId =>
        (
          form.state.values as
            | Record<string, FormDataEntry | undefined>
            | undefined
        )?.[fieldId],
      updateFieldData: (fieldId, updater) => {
        form.setFieldValue(fieldId, (prev: FormDataEntry | undefined) => {
          const current = prev ?? {};
          return {
            ...current,
            data: updater(current.data),
          };
        });
        // The form listener does not fire for a field that is not on screen,
        // which would leave `flushSave` with nothing to write.
        onChange();
      },
      addAttachment: handleAddAttachment,
      flushSave,
      navigateToField: fieldId => {
        setNavigateToFieldRequest({fieldId, nonce: Date.now()});
      },
    });
    return unregister;
  }, [
    taskStore,
    props.config.projectId,
    props.recordId,
    props.formId,
    props.mode,
    props.activeUser,
    ensureWorkingRevision,
    form,
    handleAddAttachment,
    flushSave,
    onChange,
  ]);

  // ---------------------------------------------------------------------------
  // Navigation Data Preparation (using refactored hook)
  // ---------------------------------------------------------------------------
  const navigationData = useNavigationDataPreparation({
    recordId: props.recordId,
    revisionId: props.revisionId,
    formId: props.formId,
    activeUser: props.activeUser,
    mode: props.mode,
    navigationContext: props.navigationContext,
    config: props.config,
    uiSpec: dataEngine.uiSpec,
    onError: handleError,
    flushSave,
  });

  // ---------------------------------------------------------------------------
  // Navigation Logic
  // ---------------------------------------------------------------------------
  const {buttons: navigationButtons, onCompleteHandler} = useNavigationLogic({
    currentFormLabel: getFormLabel({
      uiSpec: dataEngine.uiSpec,
      formId: props.formId,
    }),
    navigationType: navigationData.navigationType,
    explicitParentInfo: navigationData.explicitParentInfo,
    navigationService: {
      toRecord: props.config.navigation.toRecord,
      navigateToRecordList: props.config.navigation.navigateToRecordList,
      navigateToViewRecord: props.config.navigation.navigateToViewRecord,
    },
    flushSave,
    hasPendingSave,
    isFormSaving: isSaving,
    impliedParents: navigationData.impliedParents,
    createAnotherChild: navigationData.createAnotherChild,
  });

  // ---------------------------------------------------------------------------
  // Warn the user before finishing if required fields or errors remain.
  // ---------------------------------------------------------------------------
  const [confirmFinishOpen, setConfirmFinishOpen] = useState(false);
  const pendingFinishRef = useRef<null | (() => void | Promise<void>)>(null);
  const firstIssueFieldRef = useRef<string | null>(null);
  // Prevents a double-click from running the guard twice while flushSave is awaiting.
  const guardInFlightRef = useRef(false);
  const [issueCount, setIssueCount] = useState(0);

  const formLabel = useMemo(
    () =>
      getFormLabel({uiSpec: dataEngine.uiSpec, formId: props.formId}) ||
      'record',
    [dataEngine.uiSpec, props.formId]
  );

  // Scroll to the first field that still has an issue.
  const scrollToFirstIssue = useCallback(() => {
    const name = firstIssueFieldRef.current;
    if (!name) return;
    const el = document.getElementById(getFieldId({fieldId: name}));
    el?.scrollIntoView({behavior: 'smooth', block: 'center'});
  }, []);

  // ---------------------------------------------------------------------------
  // Attachment saving lock (prevent navigation until attachment in PouchDB)
  // ---------------------------------------------------------------------------
  const isAttachmentSaving = attachmentSavingCounts.size > 0;

  // Proceed with flush + issue check after scope-boundary tasks are resolved.
  const runFinishValidationAndNavigate = useCallback(
    async (onClick: () => void | Promise<void>) => {
      try {
        await flushSave();
      } catch (err) {
        logWarn('[guardFinish] flushSave failed before issue check', {err});
        return;
      }

      const progress = completion({
        uiSpec: dataEngine.uiSpec,
        formId: props.formId,
        data: form.state.values ?? {},
        visibilityMap: visibleMap,
      });

      const problematic = new Set<string>(progress.incompleteRequired);
      for (const [name, meta] of Object.entries(form.state.fieldMeta ?? {})) {
        if ((meta?.errors as unknown[] | undefined)?.length) {
          problematic.add(name);
        }
      }

      if (problematic.size === 0) {
        await onClick();
        return;
      }

      const [firstField] = problematic;
      setIssueCount(problematic.size);
      firstIssueFieldRef.current = firstField ?? null;
      pendingFinishRef.current = onClick;
      setConfirmFinishOpen(true);
    },
    [flushSave, dataEngine.uiSpec, form, visibleMap, props.formId]
  );

  // On Finish: resolve scope-crossing background tasks first, then flush pending
  // saves and check for unresolved issues.
  const guardFinish = useCallback(
    (onClick: () => void | Promise<void>) => async () => {
      if (guardInFlightRef.current) return;
      guardInFlightRef.current = true;
      try {
        const nextDestination =
          navigationData.navigationType === 'child' &&
          navigationData.explicitParentInfo
            ? {
                nextRecordId: navigationData.explicitParentInfo.recordId,
                nextLineageRecordIds:
                  props.navigationContext.mode === 'child'
                    ? props.navigationContext.lineage
                        .slice(0, -1)
                        .map(entry => entry.recordId)
                    : [],
              }
            : {
                nextRecordId: null,
                nextLineageRecordIds: [],
              };

        const boundary = taskStore.evaluateScopeBoundary(nextDestination);
        if (boundary.blockTasks.length > 0) {
          handleError(
            `Wait for "${boundary.blockTasks[0].label}" to finish before leaving this form.`
          );
          return;
        }
        if (boundary.flushTasks.length > 0) {
          await taskStore.flushTaskIds(boundary.flushTasks.map(t => t.id));
        }
        if (boundary.stopAndCommitTasks.length > 0) {
          await taskStore.stopAndCommitTaskIds(
            boundary.stopAndCommitTasks.map(t => t.id)
          );
        }
        if (boundary.cancelTasks.length > 0) {
          await taskStore.cancelTaskIds(boundary.cancelTasks.map(t => t.id));
        }
        if (boundary.confirmTasks.length > 0) {
          pendingScopeFinishRef.current = () =>
            runFinishValidationAndNavigate(onClick);
          setScopeConfirmTasks(boundary.confirmTasks);
          return;
        }

        await runFinishValidationAndNavigate(onClick);
      } catch (err) {
        logWarn('[guardFinish] Failed to finish', {err});
        handleError('Could not finish this form. Please try again.');
      } finally {
        guardInFlightRef.current = false;
      }
    },
    [
      navigationData.navigationType,
      navigationData.explicitParentInfo,
      props.navigationContext,
      taskStore,
      handleError,
      runFinishValidationAndNavigate,
    ]
  );

  // Lock nav buttons while an attachment saves; finish buttons go via guardFinish.
  const navigationButtonsWithAttachmentLock = useMemo(() => {
    return navigationButtons.map(b => {
      const base = isAttachmentSaving
        ? {
            ...b,
            disabled: true,
            loading: true,
            statusText: 'saving attachment…',
          }
        : b;
      return b.requiresFinishGuard
        ? {...base, onClick: guardFinish(b.onClick)}
        : base;
    });
  }, [navigationButtons, isAttachmentSaving, guardFinish]);

  const onCompleteHandlerWithAttachmentLock = useMemo(() => {
    if (isAttachmentSaving) {
      return {
        ...onCompleteHandler,
        onClick: async () => {
          // no-op: completion is blocked until attachment stored
        },
      };
    }
    return {
      ...onCompleteHandler,
      onClick: guardFinish(onCompleteHandler.onClick),
    };
  }, [onCompleteHandler, isAttachmentSaving, guardFinish]);

  // ---------------------------------------------------------------------------
  // Form Manager Config
  // ---------------------------------------------------------------------------
  const formManagerConfig: FullFormManagerConfig = useMemo(
    () => ({
      ...props.config,
      onCompleteHandler: onCompleteHandlerWithAttachmentLock,
      navigationContext: props.navigationContext,
      attachmentHandlers: {
        addAttachment: handleAddAttachment,
        removeAttachment: handleRemoveAttachment,
        setAttachmentSaving,
      },
      attachmentSaving: {
        isSaving: () => attachmentSavingCounts.size > 0,
      },
      trigger: {
        commit: flushSave,
      },
      taskContext: {
        recordId: props.recordId,
        formId: props.formId,
        formLabel,
        recordLabel: props.recordLabel ?? props.recordId,
      },
    }),
    [
      onCompleteHandlerWithAttachmentLock,
      props.config,
      props.navigationContext,
      props.recordId,
      props.formId,
      formLabel,
      props.recordLabel,
      handleAddAttachment,
      handleRemoveAttachment,
      setAttachmentSaving,
      attachmentSavingCounts.size,
      flushSave,
    ]
  );

  // ---------------------------------------------------------------------------
  // Auto-Increment Initialization
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!props.config.incrementerService) return;
    if (autoIncrementInitializedRef.current) return;

    const initialize = async () => {
      autoIncrementInitializedRef.current = true;

      await initializeAutoIncrementFields({
        form: form as FaimsForm,
        formId: props.formId,
        incrementerService: props.config.incrementerService,
        initialData: props.initialData,
        onIssue: fieldRefs => {
          props.config.incrementerService.onIssue(fieldRefs, () => {
            autoIncrementInitializedRef.current = false;
          });
        },
      });
    };

    initialize();
  }, [
    props.mode,
    props.formId,
    props.config.incrementerService,
    props.initialData,
    autoIncrementInitializedRef.current,
    props.debugMode,
  ]);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  return (
    <Stack sx={{gap: 1.5}}>
      {/* Error Snackbar */}
      <Snackbar
        open={errorOpen}
        autoHideDuration={4000}
        onClose={() => setErrorOpen(false)}
        anchorOrigin={{vertical: 'bottom', horizontal: 'right'}}
      >
        <Alert
          onClose={() => {
            setErrorOpen(false);
            setErrorMessage('');
          }}
          severity="error"
          variant="filled"
        >
          {errorMessage}
        </Alert>
      </Snackbar>

      {/* Header: Breadcrumbs + Save Status */}
      <Grid
        container
        sx={{justifyContent: 'space-between', gap: 0.5, alignItems: 'center'}}
      >
        <Grid size={7.75}>
          <FormBreadcrumbs
            config={props.config}
            currentFormId={props.formId}
            navigateToRecordList={props.config.navigation.navigateToRecordList}
            navigationContext={props.navigationContext}
          />
        </Grid>
        <Grid size={3.75} sx={{paddingRight: 1}}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 0.5,
            }}
          >
            {isSaving || hasPendingSave ? (
              <>
                <CircularProgress size={14} color="inherit" />
                <Typography variant="body2" color="text.secondary">
                  Saving...
                </Typography>
              </>
            ) : (
              <>
                <CheckIcon sx={{fontSize: 16, color: 'success.main'}} />
                <Typography variant="body2" color="text.secondary">
                  Saved
                </Typography>
              </>
            )}
          </Box>
        </Grid>
      </Grid>

      {/* Optional Heading Slot */}
      {props.headingSlot}

      {/* Navigation Buttons (Top) */}
      <NavigationButtonsDisplay
        buttons={navigationButtonsWithAttachmentLock}
        marginBottom={0.5}
      />

      {/* Form Progress */}
      <LiveFormProgress
        form={form as FaimsForm}
        uiSpec={dataEngine.uiSpec}
        formId={props.formId}
        visibilityMap={visibleMap}
      />

      {/* Main Form. Context (not a Field prop) so memo'd fields that do not
          consume condition values skip bag updates; only ConditionValuesBridge
          subscribes. */}
      <ConditionValuesContext.Provider value={conditionValues}>
        <FormManager
          key={props.recordId}
          form={form as FaimsForm}
          formName={props.formId}
          uiSpec={dataEngine.uiSpec}
          config={formManagerConfig}
          navigationContext={props.navigationContext}
          fieldVisibilityMap={visibleMap}
          navigateToFieldRequest={navigateToFieldRequest}
          debugMode={debugMode}
        />
      </ConditionValuesContext.Provider>

      {/* Navigation Buttons (Bottom) */}
      <NavigationButtonsDisplay
        buttons={navigationButtonsWithAttachmentLock}
        marginBottom={0.5}
      />

      {/* Scope-boundary confirmation when active continuous tasks cross scope on Finish */}
      <ScopeBoundaryDialog
        open={scopeConfirmTasks.length > 0}
        tasks={scopeConfirmTasks}
        busy={scopeConfirmBusy}
        onStay={() => {
          pendingScopeFinishRef.current = null;
          setScopeConfirmTasks([]);
        }}
        onStopAndContinue={async () => {
          const toStop = scopeConfirmTasks.map(t => t.id);
          const next = pendingScopeFinishRef.current;
          setScopeConfirmBusy(true);
          try {
            await taskStore.stopAndCommitTaskIds(toStop);
            setScopeConfirmTasks([]);
            pendingScopeFinishRef.current = null;
            if (next) await next();
          } catch (err) {
            logWarn(
              '[ScopeBoundaryDialog] Failed to stop tasks before finish',
              {
                err,
              }
            );
            pendingScopeFinishRef.current = null;
            setScopeConfirmTasks([]);
            handleError(
              'A background task could not be saved, so you have not left this form.'
            );
          } finally {
            setScopeConfirmBusy(false);
          }
        }}
        onKeepRunning={async () => {
          const toPromote = scopeConfirmTasks.map(t => t.id);
          const next = pendingScopeFinishRef.current;
          for (const id of toPromote) {
            taskStore.promoteTaskScope(id, 'notebook');
          }
          setScopeConfirmTasks([]);
          pendingScopeFinishRef.current = null;
          if (next) await next();
        }}
      />

      {/* Warning dialog when Finish is pressed with issues still open. */}
      <ConfirmDialog
        open={confirmFinishOpen}
        onClose={() => {
          // "Go back and review" — close + scroll the form to the first issue.
          pendingFinishRef.current = null;
          setConfirmFinishOpen(false);
          // Wait a tick so the dialog has unmounted before scrolling.
          setTimeout(scrollToFirstIssue, 0);
        }}
        onConfirm={async () => {
          setConfirmFinishOpen(false);
          const fn = pendingFinishRef.current;
          pendingFinishRef.current = null;
          // Finish anyway: persist + stamp again in case a location (or other)
          // edit landed after the first Finish click opened this dialog.
          try {
            await flushSave();
          } catch (err) {
            logWarn('[Finish anyway] flushSave failed', {err});
            return;
          }
          if (fn) await fn();
        }}
        title={`Are you sure you want to finish ${formLabel}?`}
        cancelLabel="Go back and review"
        confirmLabel="Finish anyway"
      >
        <Typography
          variant="body2"
          onClick={() => {
            pendingFinishRef.current = null;
            setConfirmFinishOpen(false);
            setTimeout(scrollToFirstIssue, 0);
          }}
          sx={{
            cursor: 'pointer',
            textDecoration: 'underline',
            color: 'text.primary',
          }}
        >
          <strong>{issueCount}</strong> field{issueCount === 1 ? '' : 's'} still{' '}
          {issueCount === 1 ? 'has' : 'have'} errors.
        </Typography>
      </ConfirmDialog>
    </Stack>
  );
};
