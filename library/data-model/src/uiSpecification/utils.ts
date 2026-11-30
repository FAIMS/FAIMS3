// SPDX-License-Identifier: Apache-2.0
import {HRID_STRING} from '../datamodel';
import {SPATIAL_FIELDS} from '../spatialFields';
import {FAIMSTypeName} from '../types';
import {
  EMPTY_EXPORT_COLUMN_FALLBACK,
  slugify,
  uniqueExportColumnName,
} from '../utils';
import {compileExpression} from './conditionals';
import {ExprType, FAIMS_TYPE_TO_EXPR_TYPE} from './expressions';
import {
  CompiledChoiceOption,
  CompiledFieldDefinition,
  CompiledUiSpecModel,
  FieldDefinition,
  HridFieldMap,
  NotebookUiSpec,
  UiSpecModel,
  UiSpecForm,
  ValuesObject,
} from './types';
import {compileComputedExpressionForForm} from './parentForms';
import {fieldIdsForViewset} from './formScan';

/**
 * Retrieves a viewset from the UI specification by its ID
 * @param {Object} params - The parameters object
 * @param {UiSpecModel} params.uiSpecification - The UI specification containing viewsets
 * @param {string} params.viewSetId - The ID of the viewset to retrieve
 * @returns {UiSpecForm} The requested viewset
 * @throws {Error} If the viewset ID is not found in the specification
 */
export const getViewsetByViewsetId = ({
  uiSpecification,
  viewSetId,
}: {
  uiSpecification: UiSpecModel;
  viewSetId: string;
}): UiSpecForm => {
  const viewSet = uiSpecification.viewsets[viewSetId];
  if (!viewSet) {
    throw new Error(
      `The viewset ID provided ${viewSetId} is not present in the given ui specification.`
    );
  }
  return viewSet;
};

/**
 * Retrieves a view from the UI specification by its ID
 * @param {Object} params - The parameters object
 * @param {UiSpecModel} params.uiSpecification - The UI specification containing views
 * @param {string} params.viewId - The ID of the view to retrieve
 * @returns {Object} The requested view
 * @throws {Error} If the view ID is not found in the specification
 */
export const getViewByViewId = ({
  uiSpecification,
  viewId,
}: {
  uiSpecification: UiSpecModel;
  viewId: string;
}) => {
  const view = uiSpecification.views[viewId];
  if (!view) {
    throw new Error(
      `The view ID provided ${viewId} is not present in the given ui specification.`
    );
  }
  return view;
};

/**
 * Gets the field names associated with a specific view
 * @param {Object} params - The parameters object
 * @param params.uiSpecification - The UI specification containing views
 * @param params.viewId - The ID of the view to get fields from
 * @returns {string[]} Array of field names in the view
 */
export const getFieldNamesForView = ({
  uiSpecification,
  viewId,
}: {
  uiSpecification: UiSpecModel;
  viewId: string;
}) => {
  return getViewByViewId({uiSpecification, viewId}).fields;
};

/**
 * Gets all field names across all views in a viewset. Validates the ids, then
 * delegates enumeration to {@link fieldIdsForViewset} so the strict and
 * tolerant listings cannot drift apart.
 * @param {Object} params - The parameters object
 * @param {UiSpecModel} params.uiSpecification - The UI specification containing viewsets
 * @param {string} params.viewSetId - The ID of the viewset to get fields from
 * @returns {string[]} Combined array of field names from all views in the viewset
 * @throws {Error} If the viewset ID or one of its view IDs is not in the specification
 */
export const getFieldNamesForViewset = ({
  uiSpecification,
  viewSetId,
}: {
  uiSpecification: UiSpecModel;
  viewSetId: string;
}): string[] => {
  // Validation only: the getters throw on unknown/stale ids the tolerant
  // enumeration below would silently skip
  for (const viewId of getViewsetByViewsetId({uiSpecification, viewSetId})
    .views) {
    getViewByViewId({uiSpecification, viewId});
  }
  return fieldIdsForViewset(uiSpecification, viewSetId);
};

/**
 * Gets the HRID field name for a viewset, either from explicit configuration or
 * by finding a field that starts with the HRID prefix
 * @param {Object} params - The parameters object
 * @param {UiSpecModel} params.uiSpecification - The UI specification
 * containing viewsets
 * @param {string} params.viewSetId - The ID of the viewset to search for HRID
 * field
 * @returns {string|undefined} The HRID field name if found, undefined otherwise
 */
export const getHridFieldNameForViewset = ({
  uiSpecification,
  viewSetId,
}: {
  uiSpecification: UiSpecModel;
  viewSetId: string;
}): string | undefined => {
  // Try and find the viewSet
  const viewSet = getViewsetByViewsetId({uiSpecification, viewSetId});

  // Then test if we have a specific predefined field name
  const specificHridField = viewSet.hridField;
  if (specificHridField) {
    return specificHridField;
  }

  // If not, find all visible field names
  const visibleFieldNames = getFieldNamesForViewset({
    uiSpecification,
    viewSetId,
  });

  // And then find the first matching
  for (const fieldName of visibleFieldNames) {
    if (fieldName.startsWith(HRID_STRING)) {
      return fieldName;
    }
  }

  // Otherwise return undefined and allow parent context to handle this issue
  return undefined;
};

/**
 * Finds the view and viewset IDs that contain a specific field by field name
 * @param {Object} params - The parameters object
 * @param {UiSpecModel} params.uiSpecification - The UI specification to search
 * @param {string} params.fieldName - The field name to locate
 * @returns {Object} Object containing the matching viewId and viewSetId
 * @throws {Error} If no view contains the field or if no viewset contains the matching view
 */
export const getIdsByFieldName = ({
  uiSpecification,
  fieldName,
}: {
  uiSpecification: UiSpecModel;
  fieldName: string;
}): {viewId: string; viewSetId: string} => {
  // Get all views
  const views = uiSpecification.views;

  // Iterate through and find which view has the specific field
  let matchingViewId = undefined;
  for (const viewId of Object.keys(views)) {
    const fieldNamesForView = getFieldNamesForView({uiSpecification, viewId});
    if (fieldNamesForView.includes(fieldName)) {
      matchingViewId = viewId;
      break;
    }
  }

  // Now if we can't find it, throw an error
  if (!matchingViewId) {
    throw Error(
      `Could not find a view which contains the field name ${fieldName}!`
    );
  }

  // So we have a matching view - now find which view set it's in
  let matchingViewSetId = undefined;
  const viewSets = uiSpecification.viewsets;
  for (const viewSetId of Object.keys(viewSets)) {
    // Get the views for this view set
    const viewSet = viewSets[viewSetId];
    const views = viewSet.views;
    if (views.includes(matchingViewId)) {
      matchingViewSetId = viewSetId;
      break;
    }
  }

  if (!matchingViewSetId) {
    throw Error(
      `Could not find a viewset which contains the view with ID ${matchingViewId}!`
    );
  }

  return {viewSetId: matchingViewSetId, viewId: matchingViewId};
};

/**
 * Creates a mapping of viewset IDs to their corresponding HRID field names
 * @param {UiSpecModel} uiSpecification - The UI specification to analyze
 * @returns {Record<string, string|undefined>} Map of viewset IDs to HRID field names
 */
export const getHridFieldMap = (uiSpecification: UiSpecModel): HridFieldMap => {
  // Get all viewset IDs from the specification
  const viewSetIds = Object.keys(uiSpecification.viewsets);

  // Create mapping object
  const hridFieldMap: Record<string, string | undefined> = {};

  // Iterate through viewsets and get HRID field for each
  for (const viewSetId of viewSetIds) {
    const hridField = getHridFieldNameForViewset({
      uiSpecification,
      viewSetId,
    });
    hridFieldMap[viewSetId] = hridField;
  }

  return hridFieldMap;
};

/**
 * Creates a mapping of field names to their containing view and viewset IDs
 * @param {UiSpecModel} uiSpecification - The UI specification to analyze
 * @returns {Record<string, {viewId: string, viewSetId: string}>} Map of field names to their location IDs
 */
export const getFieldToIdsMap = (
  uiSpecification: UiSpecModel
): Record<string, {viewId: string; viewSetId: string}> => {
  // Initialize the mapping object
  const fieldMap: Record<string, {viewId: string; viewSetId: string}> = {};

  // Get all viewsets
  const viewsetIds = Object.keys(uiSpecification.viewsets);

  // For each viewset, get all fields and map them
  for (const viewSetId of viewsetIds) {
    const fieldNames = getFieldNamesForViewset({
      uiSpecification,
      viewSetId,
    });

    // For each field, find its view ID and add to map
    for (const fieldName of fieldNames) {
      const ids = getIdsByFieldName({
        uiSpecification,
        fieldName,
      });
      fieldMap[fieldName] = ids;
    }
  }

  return fieldMap;
};

// The list of spatially relevant fields lives in a leaf module so the plans
// module can read it too; re-exported here for existing importers.
export {SPATIAL_FIELDS};

/**
 * Extra CSV / GIS columns appended to a field's export name, keyed by
 * `namespace::component`. Must match the suffix keys `csvFormatValue` writes
 * (asserted in `api/test/exportFieldIdentity.test.ts`).
 */
export const EXTRA_EXPORT_COLUMN_SUFFIXES: Record<string, readonly string[]> = {
  'faims-custom::TakePoint': ['_latitude', '_longitude', '_accuracy'],
  'faims-custom::AddressField': [
    '_house_number',
    '_road',
    '_suburb',
    '_town',
    '_state',
    '_postcode',
    '_country',
    '_country_code',
    '_manual',
  ],
  'mapping-plugin::MapFormField': ['_latitude', '_longitude'],
};

/** Field facts needed to list derived export columns. */
export type ExportColumnField = {
  componentNamespace: string;
  componentName: string;
  annotation?: string;
  uncertainty?: string;
};

/**
 * Columns this field emits besides its base export name (GPS / address
 * pieces, annotation, uncertainty).
 */
export function extraExportColumnNames(
  field: ExportColumnField,
  exportName: string
): string[] {
  const key = field.componentNamespace
    ? `${field.componentNamespace}::${field.componentName}`
    : field.componentName;
  const extras = (EXTRA_EXPORT_COLUMN_SUFFIXES[key] ?? []).map(
    suffix => `${exportName}${suffix}`
  );
  if (field.annotation) extras.push(`${exportName}_${field.annotation}`);
  if (field.uncertainty) extras.push(`${exportName}_${field.uncertainty}`);
  return extras;
}

/**
 * {@link uniqueExportColumnName} that also reserves
 * {@link extraExportColumnNames} so a later field cannot take `location`
 * from a TakePoint's `location_latitude`.
 */
export function uniqueFieldExportColumnName(
  raw: string,
  used: Set<string>,
  field: ExportColumnField
): string {
  return uniqueExportColumnName(
    raw,
    used,
    EMPTY_EXPORT_COLUMN_FALLBACK,
    candidate => extraExportColumnNames(field, candidate)
  );
}

export type FieldSummary = {
  /** Immutable storage id (`uiSpec.fields` key). */
  name: string;
  /**
   * CSV / GIS column name. When built by {@link getNotebookFieldTypes} this
   * is sanitised (`sanitizeExportColumnName`) and uniquified against other
   * bases and derived suffix columns — do not treat it as the raw stored
   * `exportName` from an uploaded notebook.
   */
  exportName: string;
  type: string;
  /** Component namespace from the UI spec (e.g. "faims-custom", "mapping-plugin"). */
  componentNamespace: string;
  /** Component name from the UI spec (e.g. "TakePoint", "AddressField"). */
  componentName: string;
  annotation?: string;
  viewId: string;
  viewsetId: string;
  uncertainty?: string;
  isSpatial?: boolean;
};

/** The parts of a field definition its export column names depend on. */
type ExportColumnFieldInfo = {
  exportName?: string;
  'component-namespace'?: string;
  'component-name'?: string;
  meta?: {
    annotation?: {include?: boolean; label?: string};
    uncertainty?: {include?: boolean; label?: string};
  };
};

/**
 * The uiSpec slice export column names are derived from. Structural, so
 * callers holding a partial uiSpec (such as the Control Centre's plan config
 * forms) can work out the same names the export writes.
 */
export type ExportColumnUiSpec = {
  viewsets: Record<string, {views: string[]} | undefined>;
  views: Record<string, {fields: string[]} | undefined>;
  fields: Record<string, ExportColumnFieldInfo | undefined>;
};

const exportColumnField = (
  fieldInfo: ExportColumnFieldInfo
): Required<ExportColumnField> => ({
  componentNamespace: fieldInfo['component-namespace'] ?? '',
  componentName: fieldInfo['component-name'] ?? '',
  annotation: fieldInfo.meta?.annotation?.include
    ? slugify(fieldInfo.meta.annotation.label ?? '')
    : '',
  uncertainty: fieldInfo.meta?.uncertainty?.include
    ? slugify(fieldInfo.meta.uncertainty.label ?? '')
    : '',
});

/**
 * The column (CSV) or attribute (GeoJSON / KML) name each field of a form is
 * exported under, keyed by field id. Matches {@link getNotebookFieldTypes}:
 * the stored `exportName`, sanitised and made unique in form order. Field ids
 * are opaque storage keys, so anything matching user-supplied columns or
 * attributes to fields should use these names instead.
 */
export const getExportColumnNames = ({
  uiSpecification,
  viewID,
}: {
  uiSpecification: ExportColumnUiSpec;
  viewID: string;
}): Record<string, string> => {
  const names: Record<string, string> = {};
  const used = new Set<string>();
  for (const view of uiSpecification.viewsets[viewID]?.views ?? []) {
    for (const field of uiSpecification.views[view]?.fields ?? []) {
      const fieldInfo = uiSpecification.fields[field];
      if (!fieldInfo) continue;
      const name = uniqueFieldExportColumnName(
        fieldInfo.exportName || field,
        used,
        exportColumnField(fieldInfo)
      );
      names[field] ??= name;
    }
  }
  return names;
};

/**
 * Get a list of fields for a notebook with relevant information
 * on each for the export.
 *
 * `exportName` is sanitised here: uploaded notebooks may skip designer
 * slugify, so column names must not carry CR/LF, quotes, or path
 * separators into CSV / GIS / KML output.
 *
 * @param uiSpecification UI Specification (decoded)
 * @param viewID View ID
 * @returns an array of FieldSummary objects
 */
export const getNotebookFieldTypes = ({
  uiSpecification,
  viewID,
}: {
  uiSpecification: UiSpecModel;
  viewID: string;
}) => {
  if (!(viewID in uiSpecification.viewsets)) {
    throw new Error(
      `invalid form ${viewID} not found in notebook. Available viewsets = ${Array.from(
        Object.keys(uiSpecification.viewsets)
      )}.`
    );
  }
  const views = uiSpecification.viewsets[viewID].views;
  const fields: FieldSummary[] = [];
  const usedExportNames = new Set<string>();

  views.forEach((view: string) => {
    uiSpecification.views[view].fields.forEach((field: string) => {
      const fieldInfo = uiSpecification.fields[field];
      const columnField = exportColumnField(fieldInfo);
      const {componentNamespace, componentName, annotation, uncertainty} =
        columnField;
      fields.push({
        name: field,
        exportName: uniqueFieldExportColumnName(
          fieldInfo.exportName || field,
          usedExportNames,
          columnField
        ),
        componentNamespace,
        componentName,
        type: fieldInfo['type-returned'],
        viewsetId: viewID,
        viewId: view,
        // include a hint as to whether this is a spatial field
        isSpatial: SPATIAL_FIELDS.some(f => f === componentName),
        annotation,
        uncertainty,
      });
    });
  });
  return fields;
};

/**
 * Builds a mapping of viewset IDs to their respective field summaries
 * @param uiSpecification - The UI specification containing viewsets and fields
 * @returns Map of viewset IDs to arrays of FieldSummary objects
 */
export const buildViewsetFieldSummaries = ({
  uiSpecification,
}: {
  uiSpecification: UiSpecModel;
}): Record<string, FieldSummary[]> => {
  // Get all view IDs
  const allViewIds = Array.from(Object.keys(uiSpecification.viewsets));

  // Collate map of viewset -> list of fields
  const viewFieldsMap: Record<string, FieldSummary[]> = {};

  // First do validation to ensure spatial elements are present
  for (const viewID of allViewIds) {
    // Get field info for view
    const fields = getNotebookFieldTypes({uiSpecification, viewID});

    // Collect
    viewFieldsMap[viewID] = fields;
  }

  return viewFieldsMap;
};

/**
 * Determines if any viewset in the UI specification contains spatial fields
 * @param uiSpecification - The UI specification to analyze
 * @returns True if any viewset has spatial fields, false otherwise
 */
export const isValidForSpatialExport = ({
  uiSpecification,
}: {
  uiSpecification: UiSpecModel;
}): boolean => {
  const viewInfo = buildViewsetFieldSummaries({uiSpecification});
  let hasSpatial = false;
  for (const viewID of Object.keys(viewInfo)) {
    const fields = viewInfo[viewID];
    if (fields.some(f => f.isSpatial)) {
      hasSpatial = true;
      break;
    }
  }
  return hasSpatial;
};

/**
 * For the given ui spec, viewset and current form values, considers conditional
 * rendering, visibility etc to provide a set of visible views (sections).
 * @returns  List of visible views/sections
 */
export const currentlyVisibleViews = ({
  values,
  uiSpec,
  viewsetId,
}: {
  uiSpec: CompiledUiSpecModel;
  values: ValuesObject;
  viewsetId: string;
}) => {
  return getViewsMatchingCondition(uiSpec, values, viewsetId);
};

/**
 * For the given ui spec, viewset and current form values, considers conditional
 * rendering, visibility etc to provide a set of visible fields.
 * @returns  List of visible fields
 */
export const currentlyVisibleFields = ({
  values,
  uiSpec,
  viewsetId,
}: {
  uiSpec: CompiledUiSpecModel;
  values: ValuesObject;
  viewsetId: string;
}) => {
  // Build a set of visible fields within visible views
  const views = currentlyVisibleViews({values, uiSpec, viewsetId});
  const visibleFields: string[] = [];
  for (const v of views) {
    const fieldsMatching = getFieldsMatchingCondition(uiSpec, values, v);
    // Add all fields to visible fields set
    for (const f of fieldsMatching) {
      visibleFields.push(f);
    }
  }
  return visibleFields;
};

// Map from section -> list of visible fields - section included IFF it's
// visible at all
export type FieldVisibilityMap = Record<string, string[]>;

/** Distinct visible fields: a field listed in several visible sections is still one field. */
export function visibleFieldSet(
  visibilityMap: FieldVisibilityMap
): Set<string> {
  return new Set(Object.values(visibilityMap).flat());
}

/**
 * For the given ui spec, viewset and current form values, considers conditional
 * rendering, visibility etc to provide a set of visible views and fields
 * @returns  Record mapping view -> fields (only includes view if visible)
 */
export const currentlyVisibleMap = ({
  values,
  uiSpec,
  viewsetId,
  includeStaticallyHidden,
}: {
  uiSpec: CompiledUiSpecModel;
  values: ValuesObject;
  viewsetId: string;
  /** Also include condition-visible fields that are statically hidden. */
  includeStaticallyHidden?: boolean;
}): FieldVisibilityMap => {
  // Build a set of visible fields within visible views
  const views = currentlyVisibleViews({values, uiSpec, viewsetId});
  const visibleMap: FieldVisibilityMap = {};
  for (const v of views) {
    visibleMap[v] = getFieldsMatchingCondition(uiSpec, values, v, {
      includeStaticallyHidden,
    });
  }
  return visibleMap;
};

/**
 * Retrieves the keys of fields that are marked as required from the given project UI model.
 * @param {string} viewset - name of the viewset we are interested in
 * @param {UiSpecModel} uiSpec - The project UI Spec
 * @returns {string[]} An array of keys representing the fields that are marked as required.
 */
export const requiredFields = (
  viewset: string,
  uiSpec: CompiledUiSpecModel,
  values: ValuesObject
): string[] => {
  const visibleFields = currentlyVisibleFields({
    uiSpec,
    viewsetId: viewset,
    values,
  });
  return visibleFields.filter(
    (fieldname: string) =>
      uiSpec.fields[fieldname]['component-parameters'].required
  );
};

/** Hidden explicitly in element props - e.g. templated field */
export const isFieldStaticallyHidden = (
  field: FieldDefinition | undefined
): boolean => !!field?.['component-parameters']?.hidden;

// Return a list of field or view names that should be shown, taking account
// of branching logic.

export function getFieldsMatchingCondition(
  uiSpec: CompiledUiSpecModel,
  values: {[field_name: string]: any},
  viewName: string,
  options?: {includeStaticallyHidden?: boolean}
) {
  return getFieldsForView(uiSpec, viewName).filter(field => {
    const fieldDetails = uiSpec.fields[field];
    // A stale id in the view's field list (field since deleted) is not visible
    if (!fieldDetails) {
      return false;
    }
    // Visibility condition function (compiled specs always set one; default
    // to visible if absent, mirroring getViewsMatchingCondition).
    const visibleByCondition = fieldDetails.conditionFn
      ? fieldDetails.conditionFn(values)
      : true;
    return (
      visibleByCondition &&
      (options?.includeStaticallyHidden ||
        !isFieldStaticallyHidden(fieldDetails))
    );
  });
}

export function getViewsMatchingCondition(
  uiSpec: CompiledUiSpecModel,
  values: {[field_name: string]: any},
  viewsetName: string
) {
  return getViewsForViewSet(uiSpec, viewsetName).filter(view => {
    // A stale id in the viewset's view list (section since deleted) is not visible
    const viewDetails = uiSpec.views[view];
    if (!viewDetails) {
      return false;
    }
    const fn = viewDetails.conditionFn;
    if (fn !== undefined) return fn(values);
    else return true;
  });
}

/**
 * Choice-field options live on unmodelled `component-parameters.ElementProps`.
 * Only RadioGroup / Select / MultiSelect populate this array.
 */
const choiceOptionsOnField = (
  fieldDef: CompiledFieldDefinition
): CompiledChoiceOption[] | undefined => {
  const options = (
    fieldDef['component-parameters'] as {
      ElementProps?: {options?: CompiledChoiceOption[]};
    }
  ).ElementProps?.options;
  return Array.isArray(options) ? options : undefined;
};

/**
 * Compile option-level visibility conditions in place. Only options that
 * define `condition` receive a `conditionFn`; others stay serializable-only.
 *
 * A malformed option AST does not fail notebook compile: that option is
 * hidden (`() => false`) so sibling options and the rest of the spec still
 * load.
 */
const compileChoiceOptionConditionFns = (
  fieldDef: CompiledFieldDefinition,
  fieldId: string
) => {
  const options = choiceOptionsOnField(fieldDef);
  if (!options) return;
  for (const option of options) {
    if (option?.condition == null) continue;
    try {
      option.conditionFn = compileExpression(option.condition);
    } catch (e) {
      option.conditionFn = () => false;
      console.warn(
        `Choice option "${option.value}" on field "${fieldId}" has an invalid condition`,
        e
      );
    }
  }
};

// compile all conditional expressions in this UiSpec and store the
// compiled versions as a property `conditionFn` on the field, view, or
// choice option (when that option defines a condition)
export function compileUiSpecConditionals(
  uiSpecification: UiSpecModel | NotebookUiSpec
) {
  // conditionals can appear on views, fields, or choice options
  // compile each one and add compiled fn as a property on the field/view/option
  // any field/view with no condition will get a conditionFn returning true
  // so we can always just call this fn to filter fields/views
  // choice options only get a conditionFn when `condition` is defined;
  // a bad option AST hides that option instead of failing the whole compile

  // Compiled functions are attached in place; the function returns nothing.
  const expressionFieldTypes = new Map<string, ExprType>();
  for (const field in uiSpecification.fields) {
    const t =
      FAIMS_TYPE_TO_EXPR_TYPE[uiSpecification.fields[field]['type-returned']];
    if (t) expressionFieldTypes.set(field, t);
  }

  // Required return type per computed field component.
  const COMPUTED_RETURN_TYPES: {[componentName: string]: ExprType} = {
    ComputedNumber: 'number',
    ComputedText: 'string',
  };

  for (const field in uiSpecification.fields) {
    const fieldDef = uiSpecification.fields[field] as CompiledFieldDefinition;
    fieldDef.conditionFn = compileExpression(fieldDef.condition);
    compileChoiceOptionConditionFns(fieldDef, field);

    // Compile computed field expressions at notebook load, attaching the
    // evaluator and its references in place (mirrors conditionFn above).
    // The expression is type checked against the other fields' types and
    // must produce the component's declared return type.
    const requiredType = COMPUTED_RETURN_TYPES[fieldDef['component-name']];
    if (requiredType) {
      const expr = fieldDef['component-parameters']?.expression;
      if (typeof expr === 'string' && expr.trim() !== '') {
        try {
          // Per-form compile so parent.<Field-ID> references type against
          // this form's possible parent forms.
          const compiled = compileComputedExpressionForForm({
            source: expr,
            uiSpecification: uiSpecification as UiSpecModel,
            formId:
              getViewsetForField(uiSpecification as UiSpecModel, field) ?? '',
            requiredType,
          });
          fieldDef.expressionFn = compiled.evaluate;
          fieldDef.expressionRefs = compiled.references;
        } catch (e) {
          // Invalid expression: leave unset so recompute yields a blank value.
          console.warn(
            `Computed field "${field}" has an invalid expression`,
            e
          );
        }
      }
    }
  }

  for (const view in uiSpecification.views) {
    const viewDef = uiSpecification.views[view];
    viewDef.conditionFn = compileExpression(viewDef.condition);
  }
}

export function getFieldsForViewSet(
  ui_specification: UiSpecModel,
  viewset_name: string
): {[key: string]: {[key: string]: any}} {
  const views = ui_specification.viewsets[viewset_name].views;
  const fields: {[key: string]: {[key: string]: any}} = {};
  for (const view of views) {
    const field_names = ui_specification.views[view].fields;
    for (const field_name of field_names) {
      fields[field_name] = ui_specification.fields[field_name];
    }
  }
  return fields;
}

export function getFieldLabel(uiSpec: UiSpecModel, fieldName: string) {
  if (fieldName in uiSpec.fields) {
    return uiSpec.fields[fieldName]['component-parameters'].label ?? fieldName;
  } else {
    return fieldName;
  }
}

export function getFormLabel({
  uiSpec,
  formId,
}: {
  uiSpec: UiSpecModel;
  formId: string;
}) {
  if (formId in uiSpec.viewsets) {
    return uiSpec.viewsets[formId].label ?? formId;
  } else {
    return formId;
  }
}

export function getVisibleTypes(ui_specification: UiSpecModel) {
  if (ui_specification)
    return (
      ui_specification.visible_types ||
      Object.getOwnPropertyNames(ui_specification.viewsets)
    );
  else return [];
}

/** Whether a form type's records should appear on the notebook overview map. */
export function isFormDisplayedInOverviewMap(
  uiSpec: UiSpecModel,
  formId: string
): boolean {
  if (!uiSpec || !(formId in uiSpec.viewsets)) {
    return false;
  }
  return uiSpec.viewsets[formId].displayInOverviewMap !== false;
}

/** Form type ids whose records should appear on the notebook overview map. */
export function getOverviewMapTypes(ui_specification: UiSpecModel): string[] {
  if (!ui_specification) {
    return [];
  }
  return Object.getOwnPropertyNames(ui_specification.viewsets).filter(formId =>
    isFormDisplayedInOverviewMap(ui_specification, formId)
  );
}

/**
 * Retrieves and processes summary field information for a specific viewset
 *
 * @param uiSpecification - The UI specification model containing viewset configurations
 * @param viewsetId - The identifier of the viewset to analyze
 * @returns An object containing:
 *          - enabled: boolean indicating if summary fields are configured
 *          - fieldNames: array of field names configured for summary display
 *          vertical stack display
 */
export function getSummaryFieldInformation(
  uiSpecification: UiSpecModel,
  viewsetId: string
): {
  enabled: boolean;
  fieldNames: string[];
} {
  // Check if viewset exists
  if (!uiSpecification.viewsets || !(viewsetId in uiSpecification.viewsets)) {
    return {
      enabled: false,
      fieldNames: [],
    };
  }

  const viewset = uiSpecification.viewsets[viewsetId];
  const summaryFields = viewset.summary_fields || [];
  const enabled = summaryFields.length > 0;

  return {
    enabled,
    fieldNames: enabled ? summaryFields : [],
  };
}

/**
 * Values of a form's summary_fields for display, keyed by field id in
 * summary_fields order. A missing value maps to null so JSON serialization
 * keeps the key. By default every stored value is returned (the record list
 * shows stored data as-is); pass visibleFields to drop fields outside it (the
 * Status tab drops condition-hidden fields, whose leftover values are stale).
 */
export function getSummaryValues({
  uiSpec,
  formId,
  values,
  visibleFields,
}: {
  uiSpec: UiSpecModel;
  formId: string;
  values: ValuesObject;
  /** When set, only fields in this set are returned. */
  visibleFields?: ReadonlySet<string>;
}): Record<string, unknown> {
  const {fieldNames} = getSummaryFieldInformation(uiSpec, formId);
  const summaryValues: Record<string, unknown> = {};
  for (const fieldName of fieldNames) {
    if (visibleFields && !visibleFields.has(fieldName)) continue;
    summaryValues[fieldName] = values[fieldName] ?? null;
  }
  return summaryValues;
}

export function getFieldsForView(uiSpecification: UiSpecModel, viewId: string) {
  if (viewId in uiSpecification.views) {
    return uiSpecification.views[viewId].fields;
  } else {
    return [];
  }
}

export function getFieldNamesFromFields(fields: {
  [key: string]: {[key: string]: any};
}): string[] {
  return Object.keys(fields);
}

export function getViewsForViewSet(
  uiSpecification: UiSpecModel,
  viewsetId: string
) {
  return uiSpecification.viewsets[viewsetId].views;
}

export function getViewsetForField(
  uiSpecification: UiSpecModel,
  fieldName: string
) {
  // find which section (view) it is in
  for (const section in uiSpecification.views) {
    if (uiSpecification.views[section].fields.indexOf(fieldName) >= 0) {
      // now which form (viewset) is that part of
      for (const form in uiSpecification.viewsets) {
        if (uiSpecification.viewsets[form].views.indexOf(section) >= 0) {
          return form;
        }
      }
    }
  }
  return undefined;
}

export function getReturnedTypesForViewSet(
  uiSpecification: UiSpecModel,
  viewsetId: string
): {[field_name: string]: FAIMSTypeName} {
  const fields = getFieldsForViewSet(uiSpecification, viewsetId);
  const types: {[field_name: string]: FAIMSTypeName} = {};
  for (const field_name in fields) {
    if (fields[field_name]) {
      types[field_name] = fields[field_name]['type-returned'];
    } else {
      console.warn(
        'UI Spec had an undefined field with name: ',
        field_name,
        '. Ignoring...'
      );
      continue;
    }
  }
  return types;
}
