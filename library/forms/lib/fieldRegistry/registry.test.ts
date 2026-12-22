// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it} from 'vitest';
import {
  getFieldConditionValueKind,
  getFieldVocabFromRegistry,
} from './registry';

describe('fieldRegistry metadata helpers', () => {
  describe('getFieldConditionValueKind', () => {
    it('returns registered conditionValueKind for choice, multi-choice, boolean, and ordered fields', () => {
      expect(
        getFieldConditionValueKind({
          namespace: 'faims-custom',
          name: 'RadioGroup',
        })
      ).toBe('choice');
      expect(
        getFieldConditionValueKind({
          namespace: 'faims-custom',
          name: 'Select',
        })
      ).toBe('choice');
      expect(
        getFieldConditionValueKind({
          namespace: 'faims-custom',
          name: 'MultiSelect',
        })
      ).toBe('multi-choice');
      expect(
        getFieldConditionValueKind({
          namespace: 'faims-custom',
          name: 'Checkbox',
        })
      ).toBe('boolean');

      for (const name of [
        'NumberField',
        'PercentageSlider',
        'DateTimePicker',
        'DatePicker',
        'MonthPicker',
        'TakeBearing',
        'ComputedNumber',
        // Legacy aliases inherit conditionValueKind from their canonical specs
        'ControlledNumber',
        'DateTimeNow',
      ]) {
        expect(
          getFieldConditionValueKind({namespace: 'faims-custom', name})
        ).toBe('ordered');
      }
    });

    it('defaults to text for text, display, and unknown fields', () => {
      expect(
        getFieldConditionValueKind({
          namespace: 'faims-custom',
          name: 'TextField',
        })
      ).toBe('text');
      expect(
        getFieldConditionValueKind({
          namespace: 'faims-custom',
          name: 'UnknownComponent',
        })
      ).toBe('text');
    });
  });

  describe('getFieldVocabFromRegistry', () => {
    it('extracts vocab for choice fields registered with extractVocab', () => {
      for (const name of ['RadioGroup', 'Select', 'MultiSelect']) {
        expect(
          getFieldVocabFromRegistry({
            'component-namespace': 'faims-custom',
            'component-name': name,
            'component-parameters': {
              ElementProps: {
                options: [
                  {value: 'a', label: 'Alpha'},
                  {value: 'b', label: ''},
                ],
                enableOtherOption: true,
              },
            },
          })
        ).toEqual({
          options: [
            {value: 'a', label: 'Alpha'},
            {value: 'b', label: 'b'},
          ],
          allowOther: true,
        });
      }
    });

    it('extracts hierarchical vocab for AdvancedSelect', () => {
      expect(
        getFieldVocabFromRegistry({
          'component-namespace': 'faims-custom',
          'component-name': 'AdvancedSelect',
          'component-parameters': {
            valuetype: 'full',
            ElementProps: {
              optiontree: [{name: 'Flora', children: [{name: 'Fern'}]}],
            },
          },
        })
      ).toEqual({
        options: [
          {value: 'Flora', label: 'Flora'},
          {value: 'Flora > Fern', label: 'Flora > Fern'},
        ],
        allowOther: false,
      });
    });

    it('defaults missing component-namespace to faims-custom and returns null for non-vocab or unknown fields', () => {
      expect(
        getFieldVocabFromRegistry({
          'component-name': 'RadioGroup',
          'component-parameters': {
            ElementProps: {options: [{value: 'x', label: 'X'}]},
          },
        })
      ).toEqual({
        options: [{value: 'x', label: 'X'}],
        allowOther: false,
      });

      expect(
        getFieldVocabFromRegistry({
          'component-namespace': 'faims-custom',
          'component-name': 'TextField',
          'component-parameters': {},
        })
      ).toBeNull();
      expect(
        getFieldVocabFromRegistry({
          'component-namespace': 'faims-custom',
          'component-name': 'DoesNotExist',
          'component-parameters': {},
        })
      ).toBeNull();
      expect(getFieldVocabFromRegistry(undefined)).toBeNull();
    });
  });
});
