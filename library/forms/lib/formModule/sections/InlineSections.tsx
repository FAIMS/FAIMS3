// SPDX-License-Identifier: Apache-2.0
import {UiSpecModel} from '@faims3/data-model';
import {
  FieldVisibilityMap,
  FormManagerConfig,
  NavigateToFieldRequest,
} from '../formManagers/types';
import {FaimsForm} from '../types';
import {FormSection} from './FormSection';
import {useEffect} from 'react';
import {getFieldId} from '../utils';
import {Typography} from '@mui/material';

/**
 * InlineSectionDisplay
 * Renders all sections vertically stacked (traditional long form).
 */
export const InlineSectionDisplay: React.FC<{
  form: FaimsForm;
  formId: string;
  spec: UiSpecModel;
  config: FormManagerConfig;
  /** Visibility information - undefined means full visibility (disabling this
   * feature) */
  fieldVisibilityMap: FieldVisibilityMap | undefined;
  /** Programmatic request (e.g. from BackgroundTaskDrawer) to scroll to a field */
  navigateToFieldRequest?: NavigateToFieldRequest | null;
}> = props => {
  useEffect(() => {
    const targetFieldId = props.navigateToFieldRequest?.fieldId;
    if (!targetFieldId) return;
    const scrollId = getFieldId({fieldId: targetFieldId});
    const el = document.getElementById(scrollId);
    el?.scrollIntoView({behavior: 'smooth', block: 'center'});
  }, [props.navigateToFieldRequest]);
  useEffect(() => {
    // When we first mount the component, if we have a valid nav context then we
    // should scroll to this field
    if (props.config.mode === 'full') {
      if (props.config.navigationContext.scrollTarget !== undefined) {
        const targetFieldId =
          props.config.navigationContext.scrollTarget.fieldId;
        const scrollId = getFieldId({fieldId: targetFieldId});
        const timeout = setTimeout(() => {
          const ref = document.getElementById(scrollId);
          if (ref) {
            ref.scrollIntoView({behavior: 'smooth'});
          }
        }, 500);
        return () => {
          clearTimeout(timeout);
        };
      }
    }
  }, []);

  const formSpec = props.spec.viewsets[props.formId];
  const visibleViews = props.fieldVisibilityMap
    ? Object.keys(props.fieldVisibilityMap)
    : undefined;
  return (
    <>
      {formSpec.views.map((sectionName: string) => {
        const label = props.spec.views[sectionName].label ?? sectionName;
        if (
          visibleViews
            ? visibleViews.includes(sectionName) &&
              (props.fieldVisibilityMap?.[sectionName] ?? []).length > 0
            : true
        ) {
          return (
            <>
              <Typography variant={'h4'}>{label}</Typography>
              <FormSection
                key={sectionName}
                form={props.form}
                uiSpec={props.spec}
                section={sectionName}
                config={props.config}
                fieldVisibilityMap={props.fieldVisibilityMap}
              />
            </>
          );
        } else {
          // Not visible
          return null;
        }
      })}
    </>
  );
};
