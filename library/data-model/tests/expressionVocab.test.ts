// SPDX-License-Identifier: Apache-2.0

import {
  getFieldVocab,
  parseStringDefaultLiteral,
  resolveVocabFieldId,
  validateExpressionVocab,
  type VocabFieldLike,
} from '../src/uiSpecification/expressionVocab';

const choiceField = (
  componentName: 'Select' | 'RadioGroup' | 'MultiSelect',
  label: string,
  options: Array<{value: string; label?: string}>,
  enableOtherOption = false
): VocabFieldLike => ({
  'component-name': componentName,
  'component-parameters': {
    label,
    ElementProps: {
      options: options.map(o => ({value: o.value, label: o.label ?? o.value})),
      enableOtherOption,
    },
  },
});

const advancedSelectField = (
  label: string,
  optiontree: unknown[],
  valuetype: 'full' | 'child' = 'full'
): VocabFieldLike => ({
  'component-name': 'AdvancedSelect',
  'component-parameters': {
    label,
    valuetype,
    ElementProps: {optiontree},
  },
});

const textField = (label: string): VocabFieldLike => ({
  'component-name': 'TextField',
  'component-parameters': {label},
});

describe('getFieldVocab', () => {
  it('extracts options and allowOther from RadioGroup, Select, and MultiSelect', () => {
    const radio = choiceField(
      'RadioGroup',
      'Vegetation',
      [
        {value: 'hedge', label: 'Hedge'},
        {value: 'tree', label: 'Tree'},
      ],
      false
    );
    expect(getFieldVocab(radio)).toEqual({
      options: [
        {value: 'hedge', label: 'Hedge'},
        {value: 'tree', label: 'Tree'},
      ],
      allowOther: false,
    });

    const select = choiceField('Select', 'Soil', [{value: 'clay'}], true);
    expect(getFieldVocab(select)).toEqual({
      options: [{value: 'clay', label: 'clay'}],
      allowOther: true,
    });

    const multi = choiceField(
      'MultiSelect',
      'Features',
      [{value: 'rock'}, {value: 'water'}],
      true
    );
    expect(getFieldVocab(multi)).toEqual({
      options: [
        {value: 'rock', label: 'rock'},
        {value: 'water', label: 'water'},
      ],
      allowOther: true,
    });
  });

  it('extracts full and child paths from AdvancedSelect optiontree', () => {
    const tree = [
      {
        name: 'Flora',
        children: [
          {name: 'Tree', children: []},
          {name: 'fern.png', type: 'image', label: 'Fern', children: []},
        ],
      },
    ];
    expect(getFieldVocab(advancedSelectField('Taxon', tree, 'full'))).toEqual({
      options: [
        {value: 'Flora', label: 'Flora'},
        {value: 'Flora > Tree', label: 'Flora > Tree'},
        {
          value: 'Flora > Fern(fern.png)',
          label: 'Flora > Fern(fern.png)',
        },
      ],
      allowOther: false,
    });
    expect(getFieldVocab(advancedSelectField('Taxon', tree, 'child'))).toEqual({
      options: [
        {value: 'Flora', label: 'Flora'},
        {value: 'Tree', label: 'Tree'},
        {value: 'Fern(fern.png)', label: 'Fern'},
      ],
      allowOther: false,
    });
  });

  it('returns null for non-vocabulary fields', () => {
    expect(getFieldVocab(textField('Notes'))).toBeNull();
    expect(
      getFieldVocab({
        'component-name': 'NumberField',
        'component-parameters': {label: 'Width'},
      })
    ).toBeNull();
    expect(getFieldVocab(undefined)).toBeNull();
  });
});

describe('resolveVocabFieldId', () => {
  const fields: Record<string, VocabFieldLike> = {
    f_veg: choiceField('RadioGroup', 'Vegetation', [{value: 'tree'}]),
  };

  it('resolves local, parent, and related references to the underlying field ID', () => {
    expect(resolveVocabFieldId('f_veg', fields)).toBe('f_veg');
    expect(resolveVocabFieldId('_PARENT.f_veg', fields)).toBe('f_veg');
    expect(resolveVocabFieldId('f_rel.f_veg', fields)).toBe('f_veg');
  });

  it('returns null for constants, metadata, and unknown fields', () => {
    expect(resolveVocabFieldId('_CONSTANT.PI', fields)).toBeNull();
    expect(resolveVocabFieldId('_METADATA.site', fields)).toBeNull();
    expect(resolveVocabFieldId('f_missing', fields)).toBeNull();
    expect(resolveVocabFieldId('_PARENT.f_missing', fields)).toBeNull();
  });
});

describe('validateExpressionVocab', () => {
  const fields: Record<string, VocabFieldLike> = {
    f_veg: choiceField(
      'RadioGroup',
      'Vegetation',
      [
        {value: 'hedge', label: 'Hedge'},
        {value: 'tree', label: 'Tree'},
        {value: "don't know", label: "Don't know"},
      ],
      false
    ),
    f_soil: choiceField(
      'Select',
      'Soil Type',
      [{value: 'clay'}, {value: 'sand'}],
      true
    ),
    f_empty: choiceField('RadioGroup', 'Empty Choice', [], false),
    f_many: choiceField(
      'RadioGroup',
      'Many Choices',
      ['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7', 'o8'].map(value => ({value})),
      false
    ),
    f_hier: advancedSelectField(
      'Habitat',
      [{name: 'Forest', children: [{name: 'Rainforest', children: []}]}],
      'full'
    ),
    f_notes: textField('Notes'),
  };

  it('accepts valid option comparisons with == and !=', () => {
    expect(
      validateExpressionVocab({
        source: "{f_veg} == 'hedge' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
    expect(
      validateExpressionVocab({
        source: '{f_veg} != "tree" ? 1 : 0',
        fields,
      })
    ).toEqual([]);
    expect(
      validateExpressionVocab({
        source: "{f_veg} == 'don\\'t know' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
  });

  it('reports an error when a strict fixed-vocab field is compared to an invalid option', () => {
    const issues = validateExpressionVocab({
      source: "{f_veg} == 'hedg' ? 1 : 0",
      fields,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      severity: 'error',
      ref: 'f_veg',
      fieldId: 'f_veg',
      value: 'hedg',
    });
    expect(issues[0].message).toContain('"Vegetation"');
    expect(issues[0].message).toContain("'hedg'");
    expect(issues[0].message).toContain("'hedge'");
  });

  it('validates reversed comparisons and parenthesized references', () => {
    expect(
      validateExpressionVocab({
        source: "'shrub' == {f_veg} ? 1 : 0",
        fields,
      })[0]
    ).toMatchObject({severity: 'error', fieldId: 'f_veg', value: 'shrub'});

    expect(
      validateExpressionVocab({
        source: "({f_veg}) != 'shrub' ? 1 : 0",
        fields,
      })[0]
    ).toMatchObject({severity: 'error', fieldId: 'f_veg', value: 'shrub'});
  });

  it('reports a warning (not an error) for custom values when Other is enabled', () => {
    expect(
      validateExpressionVocab({
        source: "{f_soil} == 'clay' ? 1 : 0",
        fields,
      })
    ).toEqual([]);

    const issues = validateExpressionVocab({
      source: "{f_soil} == 'loam' ? 1 : 0",
      fields,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      severity: 'warning',
      ref: 'f_soil',
      fieldId: 'f_soil',
      value: 'loam',
    });
    expect(issues[0].message).toContain("'Other: loam'");

    expect(
      validateExpressionVocab({
        source: "{f_soil} == 'Other: loam' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
  });

  it('rejects stored "Other" values on fields without Other enabled', () => {
    expect(
      validateExpressionVocab({
        source: "{f_veg} == 'Other: shrub' ? 1 : 0",
        fields,
      })[0]
    ).toMatchObject({severity: 'error', value: 'Other: shrub'});
  });

  it('validates parent and linked record references', () => {
    expect(
      validateExpressionVocab({
        source: "{_PARENT.f_veg} == 'shrub' ? 1 : 0",
        fields,
      })[0]
    ).toMatchObject({
      severity: 'error',
      ref: '_PARENT.f_veg',
      fieldId: 'f_veg',
      value: 'shrub',
    });

    expect(
      validateExpressionVocab({
        source: "{f_link.f_veg} != 'shrub' ? 1 : 0",
        fields,
      })[0]
    ).toMatchObject({
      severity: 'error',
      ref: 'f_link.f_veg',
      fieldId: 'f_veg',
      value: 'shrub',
    });
  });

  it('does not check blank defaults against the vocabulary', () => {
    expect(
      validateExpressionVocab({
        source: "{f_veg, 'n/a'} == 'tree' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
    expect(
      validateExpressionVocab({
        source: "{f_veg, ''} + {f_soil, 'unknown'}",
        fields,
      })
    ).toEqual([]);
  });

  it('validates AdvancedSelect hierarchical options', () => {
    expect(
      validateExpressionVocab({
        source: "{f_hier} == 'Forest > Rainforest' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
    expect(
      validateExpressionVocab({
        source: "{f_hier} == 'Desert' ? 1 : 0",
        fields,
      })[0]
    ).toMatchObject({severity: 'error', fieldId: 'f_hier', value: 'Desert'});
  });

  it('handles fields with no options configured and truncates long option lists', () => {
    const emptyErr = validateExpressionVocab({
      source: "{f_empty} == 'anything' ? 1 : 0",
      fields,
    });
    expect(emptyErr[0].severity).toBe('error');
    expect(emptyErr[0].message).toContain('no options configured');

    const manyErr = validateExpressionVocab({
      source: "{f_many} == 'nope' ? 1 : 0",
      fields,
    });
    expect(manyErr[0].severity).toBe('error');
    expect(manyErr[0].message).toContain('(8 total)');
  });

  it('does not flag non-vocab fields, ternary branch strings, field-to-field comparisons, or syntax errors', () => {
    expect(
      validateExpressionVocab({
        source: "{f_notes} == 'anything' ? 'Low' : 'High'",
        fields,
      })
    ).toEqual([]);
    expect(
      validateExpressionVocab({
        source: "{f_veg} == 'hedge' ? 'Low' : 'High'",
        fields,
      })
    ).toEqual([]);
    expect(
      validateExpressionVocab({
        source: '{f_veg} == {f_notes} ? 1 : 0',
        fields,
      })
    ).toEqual([]);
    expect(
      validateExpressionVocab({
        source: "{f_veg} == 'unclosed",
        fields,
      })
    ).toEqual([]);
  });

  it('deduplicates repeated identical issues', () => {
    const issues = validateExpressionVocab({
      source: "{f_veg} == 'bad' || {f_veg} != 'bad' ? 1 : 0",
      fields,
    });
    expect(issues).toHaveLength(1);
  });

  it('accepts comparisons against the reference string default value', () => {
    expect(parseStringDefaultLiteral("'not answered'")).toBe('not answered');
    expect(parseStringDefaultLiteral('"not answered"')).toBe('not answered');
    expect(parseStringDefaultLiteral("'can\\'t tell'")).toBe("can't tell");
    expect(parseStringDefaultLiteral("''")).toBe('');
    expect(parseStringDefaultLiteral('0')).toBeNull();
    expect(parseStringDefaultLiteral(undefined)).toBeNull();

    // Strict fixed-vocab field with default value
    expect(
      validateExpressionVocab({
        source: "{f_veg, 'not answered'} == 'not answered' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
    // Reversed operand order, !=, and different quote style
    expect(
      validateExpressionVocab({
        source: '"not answered" != {f_veg, \'not answered\'} ? 1 : 0',
        fields,
      })
    ).toEqual([]);
    // Empty string default
    expect(
      validateExpressionVocab({
        source: "{f_veg, ''} == '' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
    // Field with "Other" enabled should not emit a warning for its own default
    expect(
      validateExpressionVocab({
        source: "{f_soil, 'unknown'} == 'unknown' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
    // Still rejects values that match neither options nor the default
    const invalid = validateExpressionVocab({
      source: "{f_veg, 'not answered'} == 'something else' ? 1 : 0",
      fields,
    });
    expect(invalid).toHaveLength(1);
    expect(invalid[0].severity).toBe('error');
    expect(invalid[0].message).toContain("'not answered' (default)");
  });

  it('handles edge cases: Other prefix-only, empty choice field with default, nested Unary/Call AST nodes, and malformed default', () => {
    expect(parseStringDefaultLiteral("'unclosed")).toBeNull();

    // Bare "Other: " prefix without custom text still warns on allowOther fields
    const prefixOnly = validateExpressionVocab({
      source: "{f_soil} == 'Other: ' ? 1 : 0",
      fields,
    });
    expect(prefixOnly).toHaveLength(1);
    expect(prefixOnly[0].severity).toBe('warning');

    // Empty strict choice field with a custom default accepts the default and names it on invalid comparison
    expect(
      validateExpressionVocab({
        source: "{f_empty, 'none'} == 'none' ? 1 : 0",
        fields,
      })
    ).toEqual([]);
    const emptyWithDefault = validateExpressionVocab({
      source: "{f_empty, 'none'} == 'bad' ? 1 : 0",
      fields,
    });
    expect(emptyWithDefault).toHaveLength(1);
    expect(emptyWithDefault[0].message).toContain("'none' (default)");

    // UnaryExpression and CallExpression traversal
    const unaryIssues = validateExpressionVocab({
      source: "!({f_veg} == 'bad') ? 1 : 0",
      fields,
    });
    expect(unaryIssues).toHaveLength(1);
    expect(unaryIssues[0].value).toBe('bad');

    const callIssues = validateExpressionVocab({
      source: "coalesce({f_veg} == 'nope' ? 'a' : 'b', 'c')",
      fields,
    });
    expect(callIssues).toHaveLength(1);
    expect(callIssues[0].value).toBe('nope');
  });

  it('supports a custom FieldVocabLookup in getFieldVocab and validateExpressionVocab', () => {
    const customField: VocabFieldLike = {
      'component-name': 'CustomChoice',
      'component-parameters': {label: 'Custom'},
    };
    const customLookup = (field: VocabFieldLike | undefined) =>
      field?.['component-name'] === 'CustomChoice'
        ? {options: [{value: 'valid', label: 'Valid'}], allowOther: false}
        : null;

    expect(getFieldVocab(customField, customLookup)).toEqual({
      options: [{value: 'valid', label: 'Valid'}],
      allowOther: false,
    });
    // Prototype keys on the builtin fallback map must never resolve as extractors
    expect(
      getFieldVocab({'component-name': 'toString', 'component-parameters': {}})
    ).toBeNull();

    const customFields: Record<string, VocabFieldLike> = {
      f_custom: customField,
      f_veg: choiceField('RadioGroup', 'Vegetation', [{value: 'forest'}]),
    };

    expect(
      validateExpressionVocab({
        source: "{f_custom} == 'valid' ? 1 : 0",
        fields: customFields,
        getFieldVocab: customLookup,
      })
    ).toEqual([]);

    const issues = validateExpressionVocab({
      source: "{f_custom} == 'bogus' && {f_veg} == 'anything' ? 1 : 0",
      fields: customFields,
      getFieldVocab: customLookup,
    });
    // CustomChoice is validated via customLookup; f_veg returns null from customLookup so it is skipped
    expect(issues).toHaveLength(1);
    expect(issues[0].fieldId).toBe('f_custom');
    expect(issues[0].value).toBe('bogus');
  });
});
