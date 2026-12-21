// SPDX-License-Identifier: Apache-2.0
import {Alert, Box, Typography} from '@mui/material';
import {useMemo, useState} from 'react';
import {
  buildParentFieldTypes,
  buildRelatedFieldTypes,
  compileComputedExpressionForForm,
  computedFieldOrder,
  decodeMetadataRef,
  decodeParentRef,
  encodeMetadataRef,
  ExpressionError,
  ExprType,
  extractExpressionReferences,
  FAIMS_TYPE_TO_EXPR_TYPE,
  fieldIdsForViewset,
  isComputedFieldName,
  isDerivedFieldName,
  isReferenceableMetadataKey,
  splitRelatedReference,
  UiSpecModel,
  validateExpressionVocab,
} from '@faims3/data-model';
import {useAppDispatch, useAppSelector} from '../../state/hooks';
import {withUpdatedField} from '../../features/fields/shared/updateField';
import {fieldUpdated} from '../../store/slices/uiSpec';
import {config} from '@/constants';
import {computedFieldDocsUrl} from '@/lib/computed-field-docs';
import {ExpressionSyntaxHelp} from '../../features/expression-editor/ExpressionSyntaxHelp';
import {InsertKindFilter} from '../../features/expression-editor/InsertKindFilter';
import {
  type InsertKind,
  visibleInsertOptions,
} from '../../features/expression-editor/insertOptions';
import {
  applyFieldFilters,
  buildFieldSearchEntries,
} from '../../features/field-search';
import {
  selectUiFields,
  selectUiViews,
  selectUiViewSets,
  selectCustomMetadata,
} from '../../store/selectors';
import {BaseFieldEditor} from './BaseFieldEditor';
import {
  buildInsertOptions,
  createChipCatalog,
  ExpressionEditor,
} from '../../features/expression-editor';

/** Shown in the empty expression box. */
const AT_PLACEHOLDER = 'Type @ to insert a field, function or constant';

/** The `@` in the hint under the expression, drawn as a keyboard key. */
const atKeySx = {
  px: 0.75,
  py: 0.25,
  border: 1,
  borderColor: 'divider',
  borderBottomWidth: 2,
  borderRadius: 0.5,
  bgcolor: 'action.hover',
  fontFamily: 'monospace',
  fontSize: '0.9em',
  fontWeight: 700,
};

/** Props for {@link ComputedFieldEditor}. `viewId` is unused (form comes from `viewsetId`). */
type PropType = {
  fieldName: string;
  viewId: string;
  viewsetId: string;
};

/**
 * Whether a field can appear in `{ref}`: its `type-returned` maps to an
 * expression type and it is not a templated string. Computed fields are
 * allowed; the form evaluates them in dependency order.
 */
const isReferenceableField = (field: {
  'type-returned'?: string;
  'component-name'?: string;
}) => {
  const componentName = field['component-name'] ?? '';
  return (
    FAIMS_TYPE_TO_EXPR_TYPE[field['type-returned'] ?? ''] !== undefined &&
    (!isDerivedFieldName(componentName) || isComputedFieldName(componentName))
  );
};

/**
 * Property editor shared by ComputedNumber and ComputedText.
 *
 * Adds a chip expression editor under {@link BaseFieldEditor}. The stored
 * value is still `{storageId}`; chips, the `@` popup, and the fixed-vocab
 * option popup are display/insert only. The expression is compiled on change
 * and errors and vocab warnings show inline.
 */
export const ComputedFieldEditor = ({fieldName, viewsetId}: PropType) => {
  const field = useAppSelector(
    state => state.notebook.uiSpec.present.fields[fieldName]
  );
  const allFields = useAppSelector(selectUiFields);
  const custom = useAppSelector(selectCustomMetadata);
  const views = useAppSelector(selectUiViews);
  const viewsets = useAppSelector(selectUiViewSets);
  const dispatch = useAppDispatch();

  /** Designer slices cast to the data-model uiSpec shape for compile helpers. */
  const uiSpecForCompile = useMemo(
    () => ({fields: allFields, views, viewsets}) as unknown as UiSpecModel,
    [allFields, views, viewsets]
  );

  /** Designer label for a storage id, or the id if the field has none. */
  const getFieldLabelFor = (id: string) =>
    (allFields[id]?.['component-parameters']?.label as string | undefined) ??
    id;

  const expression =
    (field['component-parameters'].expression as string | undefined) || '';
  const isText = field['component-name'] === 'ComputedText';
  const requiredType: ExprType = isText ? 'string' : 'number';

  const referenceableFieldFilters = useMemo(
    () => ({
      excludeFieldIds: [fieldName],
      predicate: (_id: string, f: (typeof allFields)[string]) =>
        isReferenceableField(f),
    }),
    [fieldName]
  );

  /** Fields of this form that the expression can reference. */
  const referenceableFieldIds = useMemo(
    () =>
      applyFieldFilters(
        fieldIdsForViewset({views, viewsets}, viewsetId),
        allFields,
        referenceableFieldFilters
      ),
    [viewsetId, views, viewsets, allFields, referenceableFieldFilters]
  );
  const referenceableFieldCount = referenceableFieldIds.length;

  /** Parent-form fields insertable as `{_PARENT.Field-ID}`. */
  const parentFieldOptions = useMemo(() => {
    const {types} = buildParentFieldTypes({
      uiSpecification: uiSpecForCompile,
      formId: viewsetId,
    });
    return [...types.keys()].map(ref => {
      const fieldId = decodeParentRef(ref);
      return {
        ref,
        label: getFieldLabelFor(fieldId ?? ref),
      };
    });
  }, [uiSpecForCompile, viewsetId]);

  /** Linked-record fields insertable as `{Rel-Field-ID.Field-ID}`. */
  const relatedFieldOptions = useMemo(() => {
    const {types} = buildRelatedFieldTypes({
      uiSpecification: uiSpecForCompile,
      formId: viewsetId,
    });
    return [...types.keys()].map(ref => {
      const parts = splitRelatedReference(ref);
      if (!parts) {
        return {ref, label: getFieldLabelFor(ref)};
      }
      return {
        ref,
        label: `${getFieldLabelFor(parts.relFieldId)} > ${getFieldLabelFor(parts.fieldId)}`,
      };
    });
  }, [uiSpecForCompile, viewsetId]);

  /** Custom metadata keys insertable as `{_METADATA.key}`. */
  const metadataOptions = useMemo(
    () =>
      Object.keys(custom)
        .filter(isReferenceableMetadataKey)
        .map(key => ({ref: encodeMetadataRef(key), label: key})),
    [custom]
  );

  /**
   * Compile error, metadata/cycle checks, and fixed-vocab option validation.
   * Empty source is not an error. Uses the per-form wrapper so `{_PARENT…}`
   * is checked against this form.
   */
  const {validationError, validationWarnings} = useMemo<{
    validationError: string | null;
    validationWarnings: string[];
  }>(() => {
    if (expression.trim() === '') {
      return {validationError: null, validationWarnings: []};
    }
    try {
      compileComputedExpressionForForm({
        source: expression,
        uiSpecification: uiSpecForCompile,
        formId: viewsetId,
        requiredType,
      });
      // The compile pass types any key; only the designer knows which exist.
      const metadataKeys = extractExpressionReferences(expression)
        .map(decodeMetadataRef)
        .filter((key): key is string => key !== null);
      const missing = metadataKeys.find(key => !(key in custom));
      if (missing) {
        return {
          validationError: `{${encodeMetadataRef(missing)}}: "${missing}" is not a custom metadata key on this notebook (see the Info panel)`,
          validationWarnings: [],
        };
      }
      const unsafe = metadataKeys.find(key => !isReferenceableMetadataKey(key));
      if (unsafe) {
        return {
          validationError: `{${encodeMetadataRef(unsafe)}}: "${unsafe}" cannot be referenced - rename it to use only letters, numbers, hyphens and underscores`,
          validationWarnings: [],
        };
      }
      // A cycle through this field has no evaluation order.
      const cycle = computedFieldOrder({
        fields: uiSpecForCompile.fields,
        fieldIds: fieldIdsForViewset({views, viewsets}, viewsetId),
      }).cycles.find(path => path.includes(fieldName));
      if (cycle) {
        // Show the chain starting and ending at this field.
        const loop = cycle.slice(0, -1);
        const start = loop.indexOf(fieldName);
        const chain = [
          ...loop.slice(start),
          ...loop.slice(0, start),
          fieldName,
        ];
        return {
          validationError: `Circular reference: ${chain.map(getFieldLabelFor).join(' -> ')}. These fields depend on each other, so none of them can be calculated.`,
          validationWarnings: [],
        };
      }
      // Check fixed-vocabulary comparisons and defaults against field options.
      const vocabIssues = validateExpressionVocab({
        source: expression,
        fields: allFields,
        getFieldLabel: getFieldLabelFor,
      });
      const vocabError = vocabIssues.find(issue => issue.severity === 'error');
      if (vocabError) {
        return {validationError: vocabError.message, validationWarnings: []};
      }
      return {
        validationError: null,
        validationWarnings: vocabIssues
          .filter(issue => issue.severity === 'warning')
          .map(issue => issue.message),
      };
    } catch (e) {
      return {
        validationError:
          e instanceof ExpressionError ? e.message : 'Invalid expression',
        validationWarnings: [],
      };
    }
  }, [
    expression,
    uiSpecForCompile,
    viewsetId,
    requiredType,
    custom,
    allFields,
    views,
    viewsets,
    fieldName,
  ]);

  /** Label/kind lookup for chips; rebuilt when fields or metadata change. */
  const catalog = useMemo(
    () =>
      createChipCatalog({
        fields: allFields,
        views,
        viewsets,
        customMetadataKeys: Object.keys(custom),
        referenceableFieldIds,
      }),
    [allFields, views, viewsets, custom, referenceableFieldIds]
  );

  /** Persist the raw expression (debounced by the editor). */
  const updateExpression = (value: string) => {
    const newField = withUpdatedField(field, nextField => {
      nextField['component-parameters'].expression = value;
    });
    dispatch(fieldUpdated({fieldName, newField}));
  };

  /** Everything the `@` popup can offer for this field. */
  const insertOptions = useMemo(
    () =>
      buildInsertOptions({
        fields: buildFieldSearchEntries(
          referenceableFieldIds,
          allFields,
          views,
          viewsets
        ),
        parentFields: parentFieldOptions,
        linkedFields: relatedFieldOptions,
        metadata: metadataOptions,
      }),
    [
      referenceableFieldIds,
      allFields,
      views,
      viewsets,
      parentFieldOptions,
      relatedFieldOptions,
      metadataOptions,
    ]
  );

  /** Kinds unticked in the `@` popup's filter. */
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<InsertKind>>(
    new Set()
  );
  const popupOptions = useMemo(
    () => visibleInsertOptions(insertOptions, hiddenKinds),
    [insertOptions, hiddenKinds]
  );

  return (
    <BaseFieldEditor fieldName={fieldName}>
      <Box sx={{mb: 1}}>
        <Typography variant="subtitle2" sx={{mb: 1}}>
          Expression
        </Typography>
        <ExpressionEditor
          value={expression}
          onChange={updateExpression}
          catalog={catalog}
          insertOptions={popupOptions}
          placeholder={AT_PLACEHOLDER}
          error={validationError !== null}
        />
        <Typography
          variant="body2"
          sx={{mt: 0.75}}
          data-testid="expression-at-hint"
        >
          Type{' '}
          <Box component="kbd" sx={atKeySx}>
            @
          </Box>{' '}
          to insert a field, function or constant. Hover a chip for its details
          or to set its value when blank.
        </Typography>
        <InsertKindFilter
          options={insertOptions}
          hiddenKinds={hiddenKinds}
          onChange={setHiddenKinds}
        />
        {validationError && (
          <Alert severity="error" sx={{mt: 1}} data-testid="expression-error">
            {validationError}
          </Alert>
        )}
        {!validationError &&
          validationWarnings.map((warning, index) => (
            <Alert
              key={index}
              severity="warning"
              sx={{mt: 1}}
              data-testid="expression-warning"
            >
              {warning}
            </Alert>
          ))}
        <ExpressionSyntaxHelp
          isText={isText}
          docsUrl={computedFieldDocsUrl(config.docsUrl, isText)}
        />
        {referenceableFieldCount === 0 && (
          <Alert severity="info" sx={{mt: 2}}>
            No referenceable fields in this form. Add number, text, or checkbox
            fields to reference them in the expression.
          </Alert>
        )}
      </Box>
    </BaseFieldEditor>
  );
};
