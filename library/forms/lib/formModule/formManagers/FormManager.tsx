// SPDX-License-Identifier: Apache-2.0
import type {UiSpecModel} from '@faims3/data-model';
import {type ComponentProps} from 'react';
import {InlineSectionDisplay} from '../sections/InlineSections';
import {TabbedSectionDisplay} from '../sections/TabbedSections';
import {FaimsForm} from '../types';
import {FormStateDisplay} from './FormStateDisplay';
import {
  FieldVisibilityMap,
  FormManagerConfig,
  NavigateToFieldRequest,
} from './types';

/**
 * Props for the base FormManager component.
 */
export interface FormManagerProps extends ComponentProps<any> {
  /** The name/ID of the form to render */
  formName: string;
  /** TanStack Form instance managing form state */
  form: FaimsForm;
  /** UI specification containing form structure and field definitions */
  uiSpec: UiSpecModel;
  /** Configuration determining form mode and available features */
  config: FormManagerConfig;
  /** Visibility information - undefined means full visibility (disabling this
   * feature) */
  fieldVisibilityMap: FieldVisibilityMap | undefined;
  /** Programmatic request to switch section and scroll to a field */
  navigateToFieldRequest?: NavigateToFieldRequest | null;
  debugMode?: boolean;
}

/**
 * FormManager - Base form rendering component.
 *
 * This component handles the actual rendering of form sections and fields
 * based on the UI specification. It's used by both EditableFormManager
 * (full mode) and PreviewFormManager (preview mode).
 *
 * The form structure is defined in the uiSpec, which maps form names to
 * viewsets containing sections (views), which in turn contain fields.
 */
export const FormManager = (props: FormManagerProps) => {
  const onCompleteHandler =
    props.config.mode === 'full' ? props.config.onCompleteHandler : undefined;
  return (
    <>
      {/* Render Inline (Vertical) Layout */}
      {props.config.layout === 'inline' && (
        <InlineSectionDisplay
          config={props.config}
          form={props.form}
          formId={props.formName}
          spec={props.uiSpec}
          fieldVisibilityMap={props.fieldVisibilityMap}
          navigateToFieldRequest={props.navigateToFieldRequest}
        />
      )}

      {/* Render Tabbed (Horizontal) Layout */}
      {props.config.layout === 'tabs' && (
        <TabbedSectionDisplay
          config={props.config}
          form={props.form}
          formId={props.formName}
          spec={props.uiSpec}
          fieldVisibilityMap={props.fieldVisibilityMap}
          onCompleteHandler={onCompleteHandler}
          navigateToFieldRequest={props.navigateToFieldRequest}
        />
      )}

      {/* Debug display of current form state */}
      {props.debugMode && <FormStateDisplay form={props.form} />}
    </>
  );
};
