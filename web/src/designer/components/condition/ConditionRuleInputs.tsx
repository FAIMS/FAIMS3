// SPDX-License-Identifier: Apache-2.0

import {useConditionRuleFieldContext} from '@/hooks/use-condition-field-context';
import type {ChoiceElementProps} from '@faims3/forms';
import {
  Box,
  Checkbox,
  FormControl,
  FormHelperText,
  InputLabel,
  ListItemText,
  MenuItem,
  Select,
  TextField,
} from '@mui/material';
import {useRef, useState} from 'react';
import {
  getFieldConditionKind,
  isConditionRuleValueValid,
  isMultiValueOperator,
} from '../../domain/conditions/conditionReferences';
import type {FieldType} from '../../state/initial';
import {
  allOperators,
  ConditionRuleOperator,
  operatorDetails,
  RuleCondition,
  type ConditionRuleNode,
  type SelectableConditionOption,
} from '../../types/condition';
import {FieldSearchAutocomplete} from '../field-selector';

// helper functions for condition rule inputs:

/** Options from a Select/Radio/Multi field usable as condition RHS values. */
const getSelectableOptions = (
  fieldDef: FieldType
): SelectableConditionOption[] =>
  (fieldDef['component-parameters'] as {ElementProps?: ChoiceElementProps})
    .ElementProps?.options ?? [];

/** Fields that evaluate to a number, so their condition value must be one too. */
const isNumberField = (fieldDef: FieldType | null): boolean => {
  if (!fieldDef) return false;
  return [
    'NumberField',
    'PercentageSlider',
    'TakeBearing',
    'ComputedNumber',
  ].includes(fieldDef['component-name']);
};

/**
 * Converts the stored rule value when switching between a single-value
 * operator (string) and a multi-value operator (string[]).
 */
const coerceValueForOperator = (
  value: unknown,
  nextOperator: ConditionRuleOperator
): unknown => {
  if (isMultiValueOperator(nextOperator)) {
    if (Array.isArray(value)) return value;
    if (value === '' || value === undefined || value === null) return [];
    return [value];
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? value[0] : '';
  }

  return value;
};

// Get the allowed operators for a field based on its registered conditionValueKind
const getAllowedOperatorsForField = (
  fieldDef: FieldType | null
): ConditionRuleOperator[] => {
  if (!fieldDef) return [];

  switch (getFieldConditionKind(fieldDef)) {
    case 'multi-choice':
      return [
        'contains-one-of',
        'does-not-contain-any-of',
        'contains-all-of',
        'does-not-contain-all-of',
        'contains-regex',
        'does-not-contain-regex',
      ];
    case 'boolean':
      // Checkbox is true/false so only equal makes sense
      return ['equal'];
    case 'choice':
      // Select single: equality, or membership in a list of options
      return ['equal', 'not-equal', 'is-one-of', 'is-not-one-of'];
    case 'ordered':
      // Fields we can compare order for (numbers, dates) get greater/less as well
      return ['equal', 'not-equal', 'greater', 'less'];
    case 'text':
      // otherwise use all string valued operators
      return [
        'equal',
        'not-equal',
        'greater',
        'less',
        'string-contains',
        'string-does-not-contain',
        'regex',
      ];
  }
};

/**
 * Picks a sensible initial value when the user selects a target field.
 */
const getDefaultValueForField = (fieldDef: FieldType | null): unknown => {
  if (!fieldDef) return '';

  const kind = getFieldConditionKind(fieldDef);
  if (kind === 'boolean') return true;

  if (kind === 'choice' || kind === 'multi-choice') {
    const options = getSelectableOptions(fieldDef);
    if (options.length <= 0) return '';

    return kind === 'multi-choice' ? [options[0].value] : options[0].value;
  }

  return '';
};

/**
 * Multi-option value picker used by MultiSelect conditions and by
 * is-one-of / is-not-one-of on Select single fields.
 */
const MultiValueSelect = (props: {
  editorId: string;
  value: unknown;
  possibleOptions: SelectableConditionOption[];
  valueMismatch: boolean;
  showLabels: boolean;
  onChange: (nextValue: RuleCondition['value']) => void;
}) => {
  const {
    editorId,
    value,
    possibleOptions,
    valueMismatch,
    showLabels,
    onChange,
  } = props;
  const selectedValues = Array.isArray(value) ? (value as string[]) : [];
  const valueLabelId = `condition-value-label-${editorId}`;

  return (
    <FormControl sx={{minWidth: 0, width: '100%'}} error={valueMismatch}>
      {showLabels && <InputLabel id={valueLabelId}>Value</InputLabel>}
      <Select
        multiple
        data-testid="value-input"
        labelId={showLabels ? valueLabelId : undefined}
        label={showLabels ? 'Value' : undefined}
        value={selectedValues}
        onChange={event => {
          const nextValue = event.target.value;
          onChange(
            typeof nextValue === 'string' ? nextValue.split(',') : nextValue
          );
        }}
        // Display stored option values only in condition rules.
        renderValue={selected => selected.join(', ')}
      >
        {possibleOptions.map(option => (
          <MenuItem key={option.value} value={option.value}>
            <Checkbox checked={selectedValues.includes(option.value)} />
            <ListItemText primary={option.value} />
          </MenuItem>
        ))}
      </Select>

      {valueMismatch && (
        <FormHelperText>
          Invalid values: "
          {selectedValues
            .filter(v => !possibleOptions.some(opt => opt.value === v))
            .join(', ')}
          "
        </FormHelperText>
      )}
    </FormControl>
  );
};

/**
 * Renders the value input for a condition rule.
 *
 * The input type depends on the selected field component and operator:
 * - text input for free-text and date-like fields
 * - number input for number fields, storing a number ('' when blank)
 * - select input for single-choice fields (equal / not-equal)
 * - multi-select input for MultiSelect fields and is-one-of / is-not-one-of
 * - boolean select input for Checkbox fields
 */
const ValueEditor = (props: {
  fieldDef: FieldType;
  editorId: string;
  operator: ConditionRuleOperator;
  value: unknown;
  valueMismatch: boolean;
  onChange: (patch: Partial<RuleCondition>) => void;
  showLabels?: boolean;
}) => {
  const {
    fieldDef,
    editorId,
    operator,
    value,
    valueMismatch,
    onChange,
    showLabels = false,
  } = props;

  const conditionKind = getFieldConditionKind(fieldDef);
  const params = (fieldDef['component-parameters'] || {}) as {
    ElementProps?: ChoiceElementProps;
  };
  const possibleOptions = params.ElementProps?.options ?? [];

  const updateValue = (nextValue: RuleCondition['value']) => {
    onChange({value: nextValue});
  };

  const valueLabelId = `condition-value-label-${editorId}`;

  if (isNumberField(fieldDef)) {
    // A saved non-numeric string can't be shown by a number input, so call it
    // out instead of silently rendering a blank box.
    const isInvalidNumber =
      value !== '' &&
      value !== undefined &&
      value !== null &&
      !Number.isFinite(Number(value));

    return (
      <TextField
        variant="outlined"
        type="number"
        data-testid="value-input"
        label={showLabels ? 'Value' : undefined}
        placeholder="Value"
        value={isInvalidNumber ? '' : (value ?? '')}
        onChange={event => {
          // The browser reports '' for blank or partial input such as "-".
          const text = event.target.value;
          updateValue(text === '' ? '' : Number(text));
        }}
        slotProps={{htmlInput: {step: 'any'}}}
        sx={{minWidth: 0, width: '100%'}}
        error={isInvalidNumber}
        helperText={isInvalidNumber ? `Invalid value: "${String(value)}"` : ''}
      />
    );
  }

  switch (conditionKind) {
    /**
     * Single-choice fields: a normal Select, or a multi-select when the
     * operator compares against a list of options.
     */
    case 'choice': {
      if (isMultiValueOperator(operator)) {
        return (
          <MultiValueSelect
            editorId={editorId}
            value={value}
            possibleOptions={possibleOptions}
            valueMismatch={valueMismatch}
            showLabels={showLabels}
            onChange={updateValue}
          />
        );
      }

      const hasValue = value !== '' && value !== undefined && value !== null;
      const isValidOption = possibleOptions.some(
        option => option.value === value
      );

      return (
        <FormControl
          sx={{minWidth: 0, width: '100%'}}
          error={hasValue && !isValidOption}
        >
          {showLabels && <InputLabel id={valueLabelId}>Value</InputLabel>}
          <Select
            data-testid="value-input"
            labelId={showLabels ? valueLabelId : undefined}
            label={showLabels ? 'Value' : undefined}
            value={isValidOption ? value : (value ?? '')}
            onChange={event => updateValue(event.target.value)}
          >
            {possibleOptions.map(option => (
              <MenuItem key={option.value} value={option.value}>
                {option.value}
              </MenuItem>
            ))}
          </Select>

          {hasValue && !isValidOption && (
            <FormHelperText>Invalid value: "{String(value)}"</FormHelperText>
          )}
        </FormControl>
      );
    }

    /**
     * MultiSelect values are stored as an array.
     */
    case 'multi-choice': {
      return (
        <MultiValueSelect
          editorId={editorId}
          value={value}
          possibleOptions={possibleOptions}
          valueMismatch={valueMismatch}
          showLabels={showLabels}
          onChange={updateValue}
        />
      );
    }

    /**
     * Checkbox conditions compare against checked / not checked.
     */
    case 'boolean': {
      const booleanValue = typeof value === 'boolean' ? value : true;

      return (
        <FormControl sx={{minWidth: 0, width: '100%'}}>
          {showLabels && <InputLabel id={valueLabelId}>Value</InputLabel>}
          <Select
            data-testid="value-input"
            labelId={showLabels ? valueLabelId : undefined}
            label={showLabels ? 'Value' : undefined}
            value={booleanValue ? 'true' : 'false'}
            onChange={event => updateValue(event.target.value === 'true')}
          >
            <MenuItem value="true">Checked</MenuItem>
            <MenuItem value="false">Not Checked</MenuItem>
          </Select>
        </FormControl>
      );
    }

    /**
     * Default fallback.
     */
    default: {
      if (possibleOptions.length === 0) {
        return (
          <TextField
            variant="outlined"
            data-testid="value-input"
            label={showLabels ? 'Value' : undefined}
            placeholder="Value"
            value={value ?? ''}
            onChange={event => updateValue(event.target.value)}
            sx={{minWidth: 0, width: '100%'}}
          />
        );
      }

      const hasValue = value !== '' && value !== undefined && value !== null;
      const isValidOption = possibleOptions.some(
        option => option.value === value
      );

      return (
        <TextField
          variant="outlined"
          label={showLabels ? 'Value' : undefined}
          placeholder="Value"
          data-testid="value-input"
          value={value ?? ''}
          onChange={event => updateValue(event.target.value)}
          sx={{minWidth: 0, width: '100%'}}
          error={hasValue && !isValidOption}
          helperText={
            hasValue && !isValidOption
              ? `Invalid value: "${String(value)}"`
              : ''
          }
        />
      );
    }
  }
};

/**
 * Renders the inputs for a single condition rule row.
 *
 * The user selects:
 * - a target field
 * - an operator valid for that field type
 * - a value using the appropriate value editor
 *
 * Field selection is scoped to the current field or section context. Changes
 * are returned as partial rule patches so the parent editor can update the tree.
 */
export type ConditionRuleInputsProps = {
  rule: ConditionRuleNode;
  // update conition rule
  onChange: (patch: Partial<RuleCondition>) => void;
  field?: string;
  view?: string;
  includeField?: boolean;
  showLabels?: boolean;
};

export const ConditionRuleInputs = (props: ConditionRuleInputsProps) => {
  const {rule, onChange, field, view, includeField, showLabels} = props;

  const {allFields, fieldSearchScope, referenceEntries} =
    useConditionRuleFieldContext({
      field,
      view,
      includeField,
    });

  // Reference the operator input so the dropdown can match its width.
  const operatorControlRef = useRef<HTMLDivElement>(null);
  // Stores the current width of the operator input.
  const [operatorMenuWidth, setOperatorMenuWidth] = useState<
    number | undefined
  >(undefined);

  // Measure the operator input each time the dropdown opens.
  const updateOperatorMenuWidth = () => {
    setOperatorMenuWidth(
      operatorControlRef.current?.getBoundingClientRect().width
    );
  };

  const targetFieldDef = rule.field ? (allFields[rule.field] ?? null) : null;
  const allowedOperators = getAllowedOperatorsForField(targetFieldDef);
  const valueMismatch = !isConditionRuleValueValid(
    targetFieldDef,
    rule.value,
    rule.operator
  );

  const operatorOptions = allowedOperators.map(operator => ({
    value: operator,
    label: allOperators.get(operator) ?? operator,
    description: operatorDetails[operator]?.description,
    example: operatorDetails[operator]?.example,
  }));

  const showOperatorLabel = showLabels && allowedOperators.length > 0;

  /**
   * When the field changes, also reset operator/value to something valid for
   * the new field type.
   */
  const updateField = (fieldId: string) => {
    const nextFieldDef = allFields[fieldId] ?? null;
    const nextAllowedOperators = getAllowedOperatorsForField(nextFieldDef);

    const nextOperator = nextAllowedOperators.includes(rule.operator)
      ? rule.operator
      : (nextAllowedOperators[0] ?? 'equal');

    onChange({
      field: fieldId,
      operator: nextOperator,
      value: getDefaultValueForField(nextFieldDef),
    });
  };

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: '1fr',
          md: 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)',
        },
        gap: 2,
        width: '100%',
        minWidth: 0,
      }}
    >
      {/* Field input */}
      <Box sx={{minWidth: 0, width: '100%'}}>
        <FieldSearchAutocomplete
          value={rule.field || null}
          onChange={fieldId => updateField(fieldId || '')}
          scope={fieldSearchScope}
          extraEntries={referenceEntries}
          data-testid="field-input"
          label={showLabels ? 'Field' : undefined}
          placeholder="Field"
        />
      </Box>

      {/* Operator selector */}
      <FormControl
        // Used to measure the operator input width.
        ref={operatorControlRef}
        sx={{minWidth: 0, width: '100%'}}
        data-testid="operator-input"
        disabled={allowedOperators.length === 0}
      >
        {showOperatorLabel && (
          <InputLabel id={`condition-rule-operator-label-${rule.editorId}`}>
            Operator
          </InputLabel>
        )}
        <Select
          displayEmpty
          labelId={
            showOperatorLabel
              ? `condition-rule-operator-label-${rule.editorId}`
              : undefined
          }
          label={showOperatorLabel ? 'Operator' : undefined}
          value={allowedOperators.includes(rule.operator) ? rule.operator : ''}
          renderValue={selected => {
            if (!selected) {
              return (
                <Box component="span" sx={{color: 'text.disabled'}}>
                  Operator
                </Box>
              );
            }

            return allOperators.get(selected)?.toLowerCase() ?? selected;
          }}
          onChange={event => {
            const nextOperator = event.target
              .value as ConditionRuleNode['operator'];
            onChange({
              operator: nextOperator,
              value: coerceValueForOperator(rule.value, nextOperator),
            });
          }}
          onOpen={updateOperatorMenuWidth}
          MenuProps={{
            slotProps: {
              paper: {
                sx: {
                  // Keep the dropdown the same width as the operator input.
                  width: operatorMenuWidth,
                  maxWidth: operatorMenuWidth,
                },
              },
            },
          }}
        >
          {operatorOptions.map(option => (
            <MenuItem key={option.value} value={option.value}>
              <ListItemText
                primary={option.label}
                secondary={
                  <>
                    <Box component="span">{option.description}</Box>

                    {option.example && (
                      <Box component="span" sx={{display: 'block'}}>
                        <Box component="span" sx={{fontWeight: 700}}>
                          Example:{' '}
                        </Box>
                        {option.example}
                      </Box>
                    )}
                  </>
                }
                slotProps={{
                  primary: {
                    sx: {
                      whiteSpace: 'normal',
                      overflowWrap: 'anywhere',
                    },
                  },
                  secondary: {
                    component: 'div',
                    sx: {
                      whiteSpace: 'normal',
                      overflowWrap: 'anywhere',
                    },
                  },
                }}
              />
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      {/* Value input */}
      {targetFieldDef ? (
        <ValueEditor
          fieldDef={targetFieldDef}
          editorId={rule.editorId}
          operator={rule.operator}
          value={rule.value}
          valueMismatch={valueMismatch}
          onChange={onChange}
          showLabels={showLabels}
        />
      ) : (
        <TextField
          disabled
          label={showLabels ? 'Value' : undefined}
          placeholder="Value"
          sx={{minWidth: 0, width: '100%'}}
        />
      )}
    </Box>
  );
};
