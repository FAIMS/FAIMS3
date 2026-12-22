// SPDX-License-Identifier: Apache-2.0

import {
  BearingValue,
  buildConditionValues,
  buildParentFieldTypes,
  buildRelatedFieldTypes,
  compileComputedExpressionForForm,
  compileUiSpecConditionals,
  encodeParentRef,
  encodeRelatedRef,
  getFieldExprType,
  recomputeComputedFields,
  recomputeDerivedFields,
  type CompiledUiSpecModel,
  type UiSpecModel,
} from '../src';

function makeBearingAndAddressSpec(): UiSpecModel {
  return {
    fields: {
      bearing: {
        'component-namespace': 'faims-custom',
        'component-name': 'TakeBearing',
        'type-returned': 'faims-core::JSON',
        'component-parameters': {
          name: 'bearing',
          label: 'Bearing',
        },
      },
      address: {
        'component-namespace': 'faims-custom',
        'component-name': 'AddressField',
        'type-returned': 'faims-core::JSON',
        'component-parameters': {
          name: 'address',
          label: 'Address',
        },
      },
      southNote: {
        'component-namespace': 'faims-custom',
        'component-name': 'FAIMSTextField',
        'type-returned': 'faims-core::String',
        'component-parameters': {
          name: 'southNote',
          label: 'South Note',
        },
        condition: {
          operator: 'and',
          conditions: [
            {field: 'bearing', operator: 'greater-equal', value: 135},
            {field: 'bearing', operator: 'less-equal', value: 225},
          ],
        },
      },
      sydneyNote: {
        'component-namespace': 'faims-custom',
        'component-name': 'FAIMSTextField',
        'type-returned': 'faims-core::String',
        'component-parameters': {
          name: 'sydneyNote',
          label: 'Sydney Note',
        },
        condition: {
          field: 'address',
          operator: 'string-contains',
          value: 'Sydney',
        },
      },
      backBearing: {
        'component-namespace': 'faims-custom',
        'component-name': 'ComputedNumber',
        'type-returned': 'faims-core::Number',
        'component-parameters': {
          name: 'backBearing',
          label: 'Back Bearing',
          expression: '({bearing} + 180) % 360',
        },
      },
      formattedAddress: {
        'component-namespace': 'faims-custom',
        'component-name': 'ComputedText',
        'type-returned': 'faims-core::String',
        'component-parameters': {
          name: 'formattedAddress',
          label: 'Formatted Address',
          expression: '{address} & " (AU)"',
        },
      },
      summary: {
        'component-namespace': 'faims-custom',
        'component-name': 'TemplatedStringField',
        'type-returned': 'faims-core::String',
        'component-parameters': {
          name: 'summary',
          label: 'Summary',
          template: 'Bearing {{bearing}}°',
        },
      },
    },
    views: {
      sectionA: {
        label: 'Section A',
        fields: [
          'bearing',
          'address',
          'southNote',
          'sydneyNote',
          'backBearing',
          'formattedAddress',
          'summary',
        ],
      },
    },
    viewsets: {
      Main: {
        label: 'Main',
        views: ['sectionA'],
      },
    },
    visible_types: ['Main'],
  } as unknown as UiSpecModel;
}

describe('FieldValueMapper in conditions, expressions, and templates', () => {
  it('resolves expression types for mapped JSON fields', () => {
    const spec = makeBearingAndAddressSpec();
    expect(getFieldExprType(spec.fields.bearing)).toBe('number');
    expect(getFieldExprType(spec.fields.address)).toBe('string');
  });

  it('maps TakeBearing JSON to its numeric value in compiled conditions', () => {
    const spec = makeBearingAndAddressSpec();
    compileUiSpecConditionals(spec);
    const compiled = spec as unknown as CompiledUiSpecModel;
    const southCondition = compiled.fields.southNote.conditionFn!;

    const southBearing: BearingValue = {
      value: 180.5,
      source: 'device-compass',
      type: 'true',
    };
    const northBearing: BearingValue = {
      value: 15,
      source: 'manual',
      type: 'magnetic',
    };

    expect(southCondition({bearing: southBearing})).toBe(true);
    expect(southCondition({bearing: northBearing})).toBe(false);
    // Null / blank bearing should not coerce to 0 and satisfy <= 225
    expect(southCondition({bearing: null})).toBe(false);
  });

  it.each([90, '90'])(
    'matches TakeBearing equality against condition value %j',
    value => {
      const spec = makeBearingAndAddressSpec();
      spec.fields.southNote.condition = {
        field: 'bearing',
        operator: 'equal',
        value,
      };
      compileUiSpecConditionals(spec);
      const compiled = spec as unknown as CompiledUiSpecModel;
      const condition = compiled.fields.southNote.conditionFn!;
      const bearing = (degrees: number): BearingValue => ({
        value: degrees,
        source: 'manual',
        type: 'magnetic',
      });

      expect(condition({bearing: bearing(90)})).toBe(true);
      expect(condition({bearing: bearing(91)})).toBe(false);
      expect(condition({bearing: null})).toBe(false);
    }
  );

  it('maps AddressField JSON to its display string in compiled conditions', () => {
    const spec = makeBearingAndAddressSpec();
    compileUiSpecConditionals(spec);
    const compiled = spec as unknown as CompiledUiSpecModel;
    const sydneyCondition = compiled.fields.sydneyNote.conditionFn!;

    expect(
      sydneyCondition({
        address: {display_name: '1 George St, Sydney NSW', address: {}},
      })
    ).toBe(true);
    expect(
      sydneyCondition({
        address: {display_name: '1 Collins St, Melbourne VIC', address: {}},
      })
    ).toBe(false);
    expect(sydneyCondition({address: null})).toBe(false);
  });

  it('compiles and evaluates computed expressions referencing TakeBearing and AddressField', () => {
    const spec = makeBearingAndAddressSpec();
    const compiledExpr = compileComputedExpressionForForm({
      source: '({bearing} + 180) % 360',
      uiSpecification: spec,
      formId: 'Main',
      requiredType: 'number',
    });
    expect(compiledExpr.returnType).toBe('number');

    compileUiSpecConditionals(spec);
    const compiled = spec as unknown as CompiledUiSpecModel;

    const {changes, updates} = recomputeComputedFields({
      values: {
        bearing: {
          value: 45.5,
          source: 'device-compass',
          type: 'magnetic',
        } satisfies BearingValue,
        address: {
          display_name: '10 Macquarie St',
          address: {},
        },
      },
      uiSpecification: compiled,
      formId: 'Main',
    });

    expect(changes).toBe(true);
    expect(updates.backBearing).toBe(225.5);
    expect(updates.formattedAddress).toBe('10 Macquarie St (AU)');
  });

  it('renders TakeBearing JSON cleanly in Mustache templates', () => {
    const spec = makeBearingAndAddressSpec();
    compileUiSpecConditionals(spec);
    const compiled = spec as unknown as CompiledUiSpecModel;

    const {updates} = recomputeDerivedFields({
      values: {
        bearing: {
          value: 142.5,
          source: 'manual',
          type: 'magnetic',
        } satisfies BearingValue,
      },
      uiSpecification: compiled,
      formId: 'Main',
      context: {},
    });

    expect(updates.summary).toBe('Bearing 142.5°');
  });
});

function makeParentAndRelatedSpec(): UiSpecModel {
  const parentBearingRef = encodeParentRef('parentBearing');
  const parentAddressRef = encodeParentRef('parentAddress');
  const refBearingRef = encodeRelatedRef('refLink', 'refBearing');
  const refAddressRef = encodeRelatedRef('refLink', 'refAddress');

  return {
    fields: {
      parentBearing: {
        'component-namespace': 'faims-custom',
        'component-name': 'TakeBearing',
        'type-returned': 'faims-core::JSON',
        'component-parameters': {
          name: 'parentBearing',
          label: 'Parent Bearing',
        },
      },
      parentAddress: {
        'component-namespace': 'faims-custom',
        'component-name': 'AddressField',
        'type-returned': 'faims-core::JSON',
        'component-parameters': {
          name: 'parentAddress',
          label: 'Parent Address',
        },
      },
      childLink: {
        'component-namespace': 'faims-custom',
        'component-name': 'RelatedRecordSelector',
        'type-returned': 'faims-core::Relationship',
        'component-parameters': {
          name: 'childLink',
          label: 'Children',
          related_type: 'ChildForm',
          relation_type: 'faims-core::Child',
          multiple: true,
        },
      },
      refBearing: {
        'component-namespace': 'faims-custom',
        'component-name': 'TakeBearing',
        'type-returned': 'faims-core::JSON',
        'component-parameters': {name: 'refBearing', label: 'Ref Bearing'},
      },
      refAddress: {
        'component-namespace': 'faims-custom',
        'component-name': 'AddressField',
        'type-returned': 'faims-core::JSON',
        'component-parameters': {name: 'refAddress', label: 'Ref Address'},
      },
      refLink: {
        'component-namespace': 'faims-custom',
        'component-name': 'RelatedRecordSelector',
        'type-returned': 'faims-core::Relationship',
        'component-parameters': {
          name: 'refLink',
          label: 'Reference',
          related_type: 'RefForm',
          relation_type: 'faims-core::Linked',
          multiple: false,
        },
      },
      parentBearingGate: {
        'component-namespace': 'faims-custom',
        'component-name': 'FAIMSTextField',
        'type-returned': 'faims-core::String',
        'component-parameters': {name: 'parentBearingGate', label: 'Gate'},
        condition: {
          operator: 'and',
          conditions: [
            {field: parentBearingRef, operator: 'greater-equal', value: 90},
            {
              field: parentAddressRef,
              operator: 'string-contains',
              value: 'Sydney',
            },
          ],
        },
      },
      relatedBearingGate: {
        'component-namespace': 'faims-custom',
        'component-name': 'FAIMSTextField',
        'type-returned': 'faims-core::String',
        'component-parameters': {name: 'relatedBearingGate', label: 'Rel Gate'},
        condition: {
          operator: 'and',
          conditions: [
            {field: refBearingRef, operator: 'less', value: 180},
            {
              field: refAddressRef,
              operator: 'string-contains',
              value: 'Melbourne',
            },
          ],
        },
      },
      deltaBearing: {
        'component-namespace': 'faims-custom',
        'component-name': 'ComputedNumber',
        'type-returned': 'faims-core::Number',
        'component-parameters': {
          name: 'deltaBearing',
          label: 'Delta Bearing',
          expression: `{${parentBearingRef}} - {${refBearingRef}}`,
        },
      },
      combinedAddresses: {
        'component-namespace': 'faims-custom',
        'component-name': 'ComputedText',
        'type-returned': 'faims-core::String',
        'component-parameters': {
          name: 'combinedAddresses',
          label: 'Combined Addresses',
          expression: `{${parentAddressRef}} & " / " & {${refAddressRef}}`,
        },
      },
    },
    views: {
      parentView: {
        label: 'Parent',
        fields: ['parentBearing', 'parentAddress', 'childLink'],
      },
      refView: {
        label: 'Ref',
        fields: ['refBearing', 'refAddress'],
      },
      childView: {
        label: 'Child',
        fields: [
          'refLink',
          'parentBearingGate',
          'relatedBearingGate',
          'deltaBearing',
          'combinedAddresses',
        ],
      },
    },
    viewsets: {
      ParentForm: {label: 'ParentForm', views: ['parentView']},
      RefForm: {label: 'RefForm', views: ['refView']},
      ChildForm: {label: 'ChildForm', views: ['childView']},
    },
    visible_types: ['ParentForm', 'RefForm', 'ChildForm'],
  } as unknown as UiSpecModel;
}

describe('FieldValueMapper with parent and related references', () => {
  it('resolves expression types for mapped JSON fields on parent and related forms', () => {
    const spec = makeParentAndRelatedSpec();
    const {types: parentTypes} = buildParentFieldTypes({
      uiSpecification: spec,
      formId: 'ChildForm',
    });
    const {types: relatedTypes} = buildRelatedFieldTypes({
      uiSpecification: spec,
      formId: 'ChildForm',
    });

    expect(parentTypes.get(encodeParentRef('parentBearing'))).toBe('number');
    expect(parentTypes.get(encodeParentRef('parentAddress'))).toBe('string');
    expect(relatedTypes.get(encodeRelatedRef('refLink', 'refBearing'))).toBe(
      'number'
    );
    expect(relatedTypes.get(encodeRelatedRef('refLink', 'refAddress'))).toBe(
      'string'
    );
  });

  it('maps TakeBearing and AddressField JSON for _PARENT and related conditions', () => {
    const spec = makeParentAndRelatedSpec();
    compileUiSpecConditionals(spec);
    const compiled = spec as unknown as CompiledUiSpecModel;

    const parentGate = compiled.fields.parentBearingGate.conditionFn!;
    const relatedGate = compiled.fields.relatedBearingGate.conditionFn!;

    const matchingValues = buildConditionValues({
      values: {},
      context: {
        parentValues: {
          parentBearing: {
            value: 120,
            source: 'device-compass',
            type: 'magnetic',
          } satisfies BearingValue,
          parentAddress: {display_name: '1 George St, Sydney', address: {}},
        },
        relatedValues: {
          refLink: {
            refBearing: {
              value: 45,
              source: 'manual',
              type: 'magnetic',
            } satisfies BearingValue,
            refAddress: {display_name: '10 Collins St, Melbourne', address: {}},
          },
        },
      },
    });

    expect(parentGate(matchingValues)).toBe(true);
    expect(relatedGate(matchingValues)).toBe(true);

    const nonMatchingValues = buildConditionValues({
      values: {},
      context: {
        parentValues: {
          parentBearing: {
            value: 30,
            source: 'manual',
            type: 'magnetic',
          } satisfies BearingValue,
          parentAddress: {display_name: '1 George St, Sydney', address: {}},
        },
        relatedValues: {
          refLink: {
            refBearing: {
              value: 270,
              source: 'manual',
              type: 'magnetic',
            } satisfies BearingValue,
            refAddress: {display_name: '10 Collins St, Melbourne', address: {}},
          },
        },
      },
    });

    expect(parentGate(nonMatchingValues)).toBe(false);
    expect(relatedGate(nonMatchingValues)).toBe(false);
  });

  it('compiles and evaluates computed expressions referencing parent and related mapped JSON fields', () => {
    const spec = makeParentAndRelatedSpec();
    const compiledDelta = compileComputedExpressionForForm({
      source: `{${encodeParentRef('parentBearing')}} - {${encodeRelatedRef('refLink', 'refBearing')}}`,
      uiSpecification: spec,
      formId: 'ChildForm',
      requiredType: 'number',
    });
    expect(compiledDelta.returnType).toBe('number');

    compileUiSpecConditionals(spec);
    const compiled = spec as unknown as CompiledUiSpecModel;

    const {changes, updates} = recomputeComputedFields({
      values: {},
      uiSpecification: compiled,
      formId: 'ChildForm',
      context: {
        parentValues: {
          parentBearing: {
            value: 200,
            source: 'device-compass',
            type: 'true',
          } satisfies BearingValue,
          parentAddress: {display_name: 'Sydney HQ', address: {}},
        },
        relatedValues: {
          refLink: {
            refBearing: {
              value: 50,
              source: 'manual',
              type: 'magnetic',
            } satisfies BearingValue,
            refAddress: {display_name: 'Melbourne Depot', address: {}},
          },
        },
      },
    });

    expect(changes).toBe(true);
    expect(updates.deltaBearing).toBe(150);
    expect(updates.combinedAddresses).toBe('Sydney HQ / Melbourne Depot');
  });
});
