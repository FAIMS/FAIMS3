// SPDX-License-Identifier: Apache-2.0
/**
 * @file Unit tests for designer field-level semantic validation
 * (`validateComputedFieldExpression`, `validateCondition`, `getFieldErrors`,
 * and `createFormValidationContext`).
 */

import {describe, expect, it} from 'vitest';
import {getFieldSpec} from '../../../fields';
import type {FieldType, NotebookUISpec} from '../../../state/initial';
import type {ConditionType} from '../../../types/condition';
import {
  createFormValidationContext,
  getFieldErrors,
  validateComputedFieldExpression,
  validateCondition,
} from './validateField';

const makeField = (
  type: Parameters<typeof getFieldSpec>[0],
  id: string,
  label: string,
  extraParams: Record<string, unknown> = {}
): FieldType => {
  const field = getFieldSpec(type);
  field['component-parameters'].name = id;
  field['component-parameters'].label = label;
  Object.assign(field['component-parameters'], extraParams);
  return field;
};

const baseScope = (
  allFields: Record<string, FieldType>,
  overrides: {
    views?: NotebookUISpec['views'];
    viewsets?: NotebookUISpec['viewsets'];
    viewsetId?: string;
    customMetadata?: Record<string, unknown>;
  } = {}
) => ({
  allFields,
  views: overrides.views ?? {
    sec1: {label: 'Section 1', fields: Object.keys(allFields)},
  },
  viewsets: overrides.viewsets ?? {
    form1: {label: 'Form 1', views: ['sec1'], summary_fields: []},
  },
  viewsetId: overrides.viewsetId ?? 'form1',
  customMetadata: overrides.customMetadata ?? {},
});

describe('validateComputedFieldExpression', () => {
  it('returns no error or warnings for empty or non-string expressions', () => {
    const computed = makeField('ComputedNumber', 'f_calc', 'Calc', {
      expression: '   ',
    });
    const nonString = makeField('ComputedNumber', 'f_calc2', 'Calc 2', {
      expression: 123,
    });
    const scope = baseScope({f_calc: computed, f_calc2: nonString});

    expect(
      validateComputedFieldExpression({
        ...scope,
        fieldName: 'f_calc',
        field: computed,
      })
    ).toEqual({error: null, warnings: []});

    expect(
      validateComputedFieldExpression({
        ...scope,
        fieldName: 'f_calc2',
        field: nonString,
      })
    ).toEqual({error: null, warnings: []});
  });

  it('reports missing and unsafe {_METADATA.*} keys against notebook custom metadata', () => {
    const missingMeta = makeField('ComputedText', 'f_m1', 'M1', {
      expression: '{_METADATA.site_code}',
    });
    const unsafeMeta = makeField('ComputedText', 'f_m2', 'M2', {
      expression: '{_METADATA.site.code}',
    });
    const validMeta = makeField('ComputedText', 'f_m3', 'M3', {
      expression: '{_METADATA.site_code}',
    });

    const scope = baseScope(
      {f_m1: missingMeta, f_m2: unsafeMeta, f_m3: validMeta},
      {customMetadata: {'site.code': 'ABC'}}
    );

    expect(
      validateComputedFieldExpression({
        ...scope,
        fieldName: 'f_m1',
        field: missingMeta,
      }).error
    ).toContain('not a custom metadata key');

    expect(
      validateComputedFieldExpression({
        ...scope,
        fieldName: 'f_m2',
        field: unsafeMeta,
      }).error
    ).toContain('cannot be referenced');

    const validScope = baseScope(
      {f_m3: validMeta},
      {customMetadata: {site_code: 'S1'}}
    );
    expect(
      validateComputedFieldExpression({
        ...validScope,
        fieldName: 'f_m3',
        field: validMeta,
      })
    ).toEqual({error: null, warnings: []});
  });

  it('reports circular references across computed fields', () => {
    const a = makeField('ComputedNumber', 'f_a', 'Alpha', {
      expression: '{f_b} + 1',
    });
    const b = makeField('ComputedNumber', 'f_b', 'Beta', {
      expression: '{f_a} + 1',
    });
    const scope = baseScope({f_a: a, f_b: b});

    const result = validateComputedFieldExpression({
      ...scope,
      fieldName: 'f_a',
      field: a,
    });
    expect(result.error).toContain('Circular reference');
    expect(result.error).toContain('Alpha -> Beta -> Alpha');
  });

  it('separates strict vocab errors from warning-only "Other" comparisons', () => {
    const strictSelect = makeField('Select', 'f_strict', 'Strict', {
      ElementProps: {
        options: [{value: 'Yes', label: 'Yes'}],
        enableOtherOption: false,
      },
    });
    const otherSelect = makeField('Select', 'f_other', 'Other', {
      ElementProps: {
        options: [{value: 'Clay', label: 'Clay'}],
        enableOtherOption: true,
      },
    });
    const badStrict = makeField('ComputedNumber', 'f_c1', 'C1', {
      expression: "{f_strict} == 'No' ? 1 : 0",
    });
    const warnOther = makeField('ComputedNumber', 'f_c2', 'C2', {
      expression: "{f_other} == 'Loam' ? 1 : 0",
    });

    const scope = baseScope({
      f_strict: strictSelect,
      f_other: otherSelect,
      f_c1: badStrict,
      f_c2: warnOther,
    });

    const errRes = validateComputedFieldExpression({
      ...scope,
      fieldName: 'f_c1',
      field: badStrict,
    });
    expect(errRes.error).toContain("'No'");
    expect(errRes.warnings).toEqual([]);

    const warnRes = validateComputedFieldExpression({
      ...scope,
      fieldName: 'f_c2',
      field: warnOther,
    });
    expect(warnRes.error).toBeNull();
    expect(warnRes.warnings).toHaveLength(1);
    expect(warnRes.warnings[0]).toContain('Other: Loam');
  });
});

describe('validateCondition', () => {
  it('recursively checks nested and/or conditions for missing fields and invalid values', () => {
    const choice = makeField('Select', 'f_choice', 'Choice', {
      ElementProps: {
        options: [{value: 'A', label: 'A'}],
        enableOtherOption: false,
      },
    });
    const flag = makeField('Checkbox', 'f_flag', 'Flag');

    const condition: ConditionType = {
      operator: 'and',
      conditions: [
        {operator: 'equal', field: 'f_deleted', value: 'x'},
        {
          operator: 'or',
          conditions: [
            {operator: 'equal', field: 'f_choice', value: 'Removed'},
            {operator: 'equal', field: 'f_flag', value: 'not-a-bool'},
          ],
        },
      ],
    };

    const errors = validateCondition(condition, {
      f_choice: choice,
      f_flag: flag,
    });
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('missing field "f_deleted"');
    expect(errors[1]).toContain("invalid option 'Removed'");
    expect(errors[2]).toContain('invalid boolean value');
  });
});

describe('getFieldErrors and createFormValidationContext', () => {
  it('checks option-level conditions, deduplicates errors, and validates item-count bounds', () => {
    const selectWithBadOptionCond = makeField('Select', 'f_sel', 'Sel', {
      ElementProps: {
        options: [
          {
            value: 'Opt1',
            label: 'Opt1',
            condition: {operator: 'equal', field: 'f_gone', value: 'x'},
          },
          {
            value: 'Opt2',
            label: 'Opt2',
            condition: {operator: 'equal', field: 'f_gone', value: 'y'},
          },
        ],
      },
    });
    const photoBad = makeField('TakePhoto', 'f_photo_bad', 'Photo Bad', {
      minItems: 3,
      maxItems: 2,
    });
    const photoGood = makeField('TakePhoto', 'f_photo_good', 'Photo Good', {
      minItems: 1,
      maxItems: 3,
    });

    const scope = baseScope({
      f_sel: selectWithBadOptionCond,
      f_photo_bad: photoBad,
      f_photo_good: photoGood,
    });

    // Two options referencing the same missing field deduplicate to one message
    expect(
      getFieldErrors({
        ...scope,
        fieldName: 'f_sel',
        field: selectWithBadOptionCond,
      })
    ).toEqual(['Condition references missing field "f_gone".']);

    expect(
      getFieldErrors({
        ...scope,
        fieldName: 'f_photo_bad',
        field: photoBad,
      })
    ).toEqual(['Minimum items cannot exceed maximum items.']);

    expect(
      getFieldErrors({
        ...scope,
        fieldName: 'f_photo_good',
        field: photoGood,
      })
    ).toEqual([]);
  });

  it('validates ParentFieldDisplay and RelatedRecordSelector against valid and deleted targets', () => {
    const parentText = makeField('TextField', 'f_parent_name', 'Site Name');
    const childRel = makeField(
      'RelatedRecordSelector',
      'f_child_rel',
      'Child',
      {
        related_type: 'childForm',
        relation_type: 'faims-core::Child',
      }
    );
    const brokenRel = makeField(
      'RelatedRecordSelector',
      'f_broken_rel',
      'Broken Rel',
      {
        related_type: 'nonexistentForm',
        relation_type: 'faims-core::Linked',
      }
    );
    const validParentDisplay = makeField(
      'ParentFieldDisplay',
      'f_pfd_ok',
      'Parent Ok',
      {parentFieldId: 'f_parent_name'}
    );
    const brokenParentDisplay = makeField(
      'ParentFieldDisplay',
      'f_pfd_bad',
      'Parent Bad',
      {parentFieldId: 'f_missing_parent'}
    );

    const allFields = {
      f_parent_name: parentText,
      f_child_rel: childRel,
      f_broken_rel: brokenRel,
      f_pfd_ok: validParentDisplay,
      f_pfd_bad: brokenParentDisplay,
    };
    const views: NotebookUISpec['views'] = {
      parentSec: {
        label: 'Parent Sec',
        fields: ['f_parent_name', 'f_child_rel', 'f_broken_rel'],
      },
      childSec: {
        label: 'Child Sec',
        fields: ['f_pfd_ok', 'f_pfd_bad'],
      },
    };
    const viewsets: NotebookUISpec['viewsets'] = {
      parentForm: {
        label: 'Parent Form',
        views: ['parentSec'],
        summary_fields: [],
      },
      childForm: {label: 'Child Form', views: ['childSec'], summary_fields: []},
    };

    const parentCtx = createFormValidationContext({
      allFields,
      views,
      viewsets,
      viewsetId: 'parentForm',
      customMetadata: {},
    });
    expect(parentCtx.getFieldErrors('f_child_rel')).toEqual([]);
    expect(parentCtx.getFieldErrors('f_broken_rel')).toEqual([
      'The target form for this related record field no longer exists.',
    ]);

    const childCtx = createFormValidationContext({
      allFields,
      views,
      viewsets,
      viewsetId: 'childForm',
      customMetadata: {},
    });
    expect(childCtx.getFieldErrors('f_pfd_ok')).toEqual([]);
    expect(childCtx.getFieldErrors('f_pfd_bad')).toEqual([
      'The selected parent field no longer exists on a parent form.',
    ]);
    // Caching returns the same array reference on repeat calls
    expect(childCtx.getFieldErrors('f_pfd_bad')).toBe(
      childCtx.getFieldErrors('f_pfd_bad')
    );
  });
});
