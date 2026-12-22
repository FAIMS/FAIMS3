// SPDX-License-Identifier: Apache-2.0

/*
 * MultiSelect Component
 * This component renders a multi-selection field using Material-UI.
 * It supports two display modes:
 * - Expanded checklist: displays all options as checkboxes
 * - Dropdown select: displays options in a multi-select dropdown
 * Features:
 * - Exclusive options: certain options can be configured to deselect all others when chosen
 * - Rich text labels: option labels support sanitized HTML content
 * Props:
 * - label (string, optional): The text displayed as the field heading.
 * - helperText (string, optional): The field help text displayed below the heading.
 * - ElementProps (object): Contains the options array, expandedChecklist flag, and exclusiveOptions.
 * - required: To visually show if the field is required.
 * - disabled: Whether the field is disabled.
 */

import {
  BaseFieldParametersSchema,
  extractChoiceOptionsVocab,
  INPUT_LIMITS,
} from '@faims3/data-model';
import {
  Box,
  Checkbox,
  FormControl,
  FormControlLabel,
  ListItemText,
  MenuItem,
  Select,
  TextField,
} from '@mui/material';
import React, {useState} from 'react';
import {z} from 'zod';
import {FullFieldProps} from '../../../formModule/types';
import {
  OTHER_MARKER,
  OTHER_PREFIX,
  extractOtherText,
  isOtherOptionValue,
  otherTextFieldSx,
  useOtherOption,
} from '../../../hooks/useOtherOption';
import {ListWrapper} from '../../../rendering/fields/view/wrappers/PrimitiveWrappers';
import {schemaWithAbsent} from '../../../validationModule/readableErrors';
import {FieldInfo} from '../../types';
import {ChoiceElementPropsSchema, ChoiceOption} from '../choiceFieldParams';
import {contentToSanitizedHtml} from '../RichText/DomPurifier';
import {
  otherOptionPositionAmongVisible,
  visibleChoiceOptions,
} from '../visibleChoiceOptions';
import FieldWrapper from '../wrappers/FieldWrapper';

// ============================================================================
// Types & Schema
// ============================================================================

export const MultiSelectFieldPropsSchema = BaseFieldParametersSchema.extend({
  ElementProps: ChoiceElementPropsSchema,
});

export type MultiSelectFieldProps = z.infer<typeof MultiSelectFieldPropsSchema>;
type FieldProps = MultiSelectFieldProps & FullFieldProps;

// ============================================================================
// Sub-Components
// ============================================================================

interface ExpandedChecklistProps {
  options: ChoiceOption[];
  value: string[];
  onChange: (values: string[]) => void;
  exclusiveOptions: string[];
  disabled?: boolean;
  enableOtherOption?: boolean;
  otherOptionPosition?: number;
  otherText?: string;
  onOtherTextChange?: (text: string) => void;
  hasOtherSelected?: boolean;
  onBlur?: () => void;
}

const ExpandedChecklist = ({
  options,
  value,
  onChange,
  exclusiveOptions,
  disabled,
  enableOtherOption,
  otherOptionPosition,
  otherText,
  onOtherTextChange,
  hasOtherSelected,
  onBlur,
}: ExpandedChecklistProps) => {
  // Show Other at the position chosen in the notebook designer.
  const otherPosition = Math.max(
    0,
    Math.min(otherOptionPosition ?? options.length, options.length)
  );
  // Exclusive choices are matched by stored value, not rendered label.
  const selectedExclusiveOption = value.find(v => exclusiveOptions.includes(v));

  const handleChange = (optionValue: string) => {
    if (optionValue === OTHER_MARKER) {
      // Other must not be selected while an exclusive option is active.
      if (selectedExclusiveOption !== undefined) return;
      if (hasOtherSelected) {
        onChange(value.filter(v => v !== OTHER_MARKER));
      } else {
        onChange([...value, OTHER_MARKER]);
      }
      return;
    }

    if (exclusiveOptions.includes(optionValue)) {
      onChange(value.includes(optionValue) ? [] : [optionValue]);
    } else {
      if (!selectedExclusiveOption) {
        const newValues = value.includes(optionValue)
          ? value.filter(v => v !== optionValue)
          : [...value, optionValue];
        onChange(newValues);
      }
    }
  };

  // Render the "Other" option component
  const renderOtherOption = () => (
    <FormControlLabel
      key="__other__"
      control={
        <Checkbox
          checked={hasOtherSelected || false}
          onChange={() => handleChange(OTHER_MARKER)}
          disabled={selectedExclusiveOption !== undefined || disabled}
          sx={{
            padding: '4px 8px 4px 0',
          }}
        />
      }
      label={
        <TextField
          size="small"
          placeholder="Other"
          value={otherText || ''}
          onChange={e => {
            // Do not let typing bypass the disabled Other checkbox.
            if (selectedExclusiveOption !== undefined || disabled) return;
            if (!hasOtherSelected && e.target.value.length > 0) {
              onChange([...value, OTHER_MARKER]);
            }
            onOtherTextChange?.(e.target.value);
          }}
          onFocus={() => {
            if (selectedExclusiveOption !== undefined || disabled) return;
            if (!hasOtherSelected) {
              onChange([...value, OTHER_MARKER]);
            }
          }}
          onBlur={onBlur}
          disabled={selectedExclusiveOption !== undefined || disabled}
          variant="standard"
          multiline
          sx={{
            minWidth: '200px',
            ...otherTextFieldSx,
          }}
        />
      }
      sx={{
        alignItems: 'center',
        m: 0,
      }}
    />
  );

  // Render a regular option component
  const renderOption = (option: ChoiceOption) => (
    <FormControlLabel
      key={option.key ?? option.value}
      control={
        <Checkbox
          checked={value.includes(option.value)}
          onChange={() => handleChange(option.value)}
          disabled={
            (selectedExclusiveOption !== undefined &&
              option.value !== selectedExclusiveOption) ||
            disabled
          }
          sx={{
            padding: '4px 8px 4px 0',
          }}
        />
      }
      label={
        <span
          style={{
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            lineHeight: '1.5',
          }}
          dangerouslySetInnerHTML={{
            // we don't want inline html here - wraps label in a <p> tag
            __html: contentToSanitizedHtml({
              content: option.label,
              inline: false,
            }),
          }}
        />
      }
      sx={{
        alignItems: 'center',
        mb: 1,
        m: 0,
      }}
    />
  );

  const renderItems = () => {
    const items: React.ReactNode[] = [];
    let optionIndex = 0;

    for (let i = 0; i <= options.length; i++) {
      if (enableOtherOption && i === otherPosition) {
        items.push(renderOtherOption());
      }
      if (optionIndex < options.length) {
        items.push(renderOption(options[optionIndex]));
        optionIndex++;
      }
    }
    return items;
  };

  return (
    <FormControl sx={{width: '100%'}} disabled={disabled}>
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          borderBottom: '1px solid #eee',
          pb: 1.5,
        }}
      >
        {renderItems()}
      </Box>
    </FormControl>
  );
};

interface MuiMultiSelectProps {
  options: ChoiceOption[];
  value: string[];
  onChange: (values: string[]) => void;
  exclusiveOptions: string[];
  disabled?: boolean;
  onBlur?: () => void;
  enableOtherOption?: boolean;
  otherOptionPosition?: number;
  otherText?: string;
  onOtherTextChange?: (text: string) => void;
  hasOtherSelected?: boolean;
}

const MuiMultiSelect = ({
  options,
  value,
  onChange,
  exclusiveOptions,
  disabled,
  onBlur,
  enableOtherOption,
  otherOptionPosition,
  otherText,
  onOtherTextChange,
  hasOtherSelected,
}: MuiMultiSelectProps) => {
  // Show Other at the position chosen in the notebook designer.
  const otherPosition = Math.max(
    0,
    Math.min(otherOptionPosition ?? options.length, options.length)
  );
  // state to control dropdown open/close
  const [isOpen, setIsOpen] = useState(false);

  const handleChange = (event: any) => {
    const selectedValues = event.target.value;

    let exclusive = undefined;
    for (const v of selectedValues) {
      if (exclusiveOptions.includes(v)) {
        exclusive = v;
        break;
      }
    }

    if (exclusive) {
      onChange([exclusive]);
      return;
    }

    onChange(selectedValues);
  };

  const selectedExclusiveOption = value.find(v => exclusiveOptions.includes(v));

  return (
    <>
      <FormControl
        sx={{
          width: '100%',
          '& .MuiSelect-select': {
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            padding: '12px',
          },
        }}
        disabled={disabled}
      >
        <Select
          multiple
          open={isOpen}
          onOpen={() => setIsOpen(true)}
          onClose={() => setIsOpen(false)}
          onChange={handleChange}
          onBlur={onBlur}
          value={value}
          renderValue={selected => (
            <span>
              {(selected as string[]).map((v, index) => {
                const label =
                  v === OTHER_MARKER
                    ? otherText || 'Other'
                    : isOtherOptionValue(v)
                      ? extractOtherText(v) || 'Other'
                      : (options.find(option => option.value === v)?.label ??
                        v);

                const isOther = v === OTHER_MARKER || isOtherOptionValue(v);

                return (
                  <React.Fragment key={`${v}-${index}`}>
                    {/* Separate selected options without combining their Markdown. */}
                    {index > 0 && ', '}

                    {isOther ? (
                      label
                    ) : (
                      <span
                        dangerouslySetInnerHTML={{
                          // Parse each label separately to prevent Markdown formatting from spanning options.
                          __html: contentToSanitizedHtml({
                            content: label,
                            inline: true,
                          }),
                        }}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </span>
          )}
          MenuProps={{
            slotProps: {
              paper: {
                style: {
                  maxHeight: 300,
                  marginTop: 8,
                },
              },
            },
          }}
        >
          {/* Render options and "Other" in correct order */}
          {(() => {
            const items: React.ReactNode[] = [];
            let optionIndex = 0;

            // Render the "Other" option component
            const renderOtherMenuItem = () => (
              <MenuItem
                key="__other__"
                value={OTHER_MARKER}
                disabled={selectedExclusiveOption !== undefined}
                sx={{
                  whiteSpace: 'normal',
                  wordWrap: 'break-word',
                  display: 'flex',
                  alignItems: 'flex-start',
                  padding: '8px 16px',
                }}
                onKeyDown={e => {
                  e.stopPropagation();
                }}
              >
                <Checkbox
                  checked={hasOtherSelected || false}
                  sx={{mr: 1, alignSelf: 'flex-start', mt: '4px'}}
                />
                <TextField
                  size="small"
                  placeholder="Other"
                  value={otherText || ''}
                  onChange={e => {
                    e.stopPropagation();
                    // Never enable Other through typing while exclusive is active.
                    if (selectedExclusiveOption !== undefined || disabled)
                      return;
                    if (!hasOtherSelected && e.target.value.length > 0) {
                      onChange([...value, OTHER_MARKER]);
                    }
                    onOtherTextChange?.(e.target.value);
                  }}
                  onClick={e => {
                    e.stopPropagation();
                    if (selectedExclusiveOption !== undefined || disabled)
                      return;
                    if (!hasOtherSelected) {
                      onChange([...value, OTHER_MARKER]);
                    }
                  }}
                  onBlur={e => {
                    e.stopPropagation();
                    onBlur?.();
                  }}
                  onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setIsOpen(false);
                    }
                  }}
                  disabled={selectedExclusiveOption !== undefined || disabled}
                  variant="standard"
                  multiline
                  fullWidth
                  slotProps={{
                    htmlInput: {
                      maxLength: INPUT_LIMITS.SHORT_TEXT_MAX_LENGTH,
                    },
                  }}
                  sx={{
                    flex: 1,
                    ...otherTextFieldSx,
                    '& .MuiInput-input': {
                      ...((otherTextFieldSx as any)['& .MuiInput-input'] || {}),
                      padding: '4px 0',
                    },
                  }}
                />
              </MenuItem>
            );

            // Render a regular option MenuItem
            const renderOptionMenuItem = (option: ChoiceOption) => (
              <MenuItem
                key={option.key ?? option.value}
                value={option.value}
                disabled={
                  selectedExclusiveOption !== undefined &&
                  option.value !== selectedExclusiveOption
                }
                sx={{
                  whiteSpace: 'normal',
                  wordWrap: 'break-word',
                }}
              >
                <Checkbox checked={value.includes(option.value)} />
                <ListItemText
                  primary={
                    <span
                      style={{
                        whiteSpace: 'normal',
                        wordBreak: 'break-word',
                      }}
                      dangerouslySetInnerHTML={{
                        __html: contentToSanitizedHtml({
                          content: option.label,
                          inline: false,
                        }),
                      }}
                    />
                  }
                />
              </MenuItem>
            );

            for (let i = 0; i <= options.length; i++) {
              // Render "Other" at its position
              if (enableOtherOption && i === otherPosition) {
                items.push(renderOtherMenuItem());
              }
              // Render regular option
              if (optionIndex < options.length) {
                items.push(renderOptionMenuItem(options[optionIndex]));
                optionIndex++;
              }
            }

            return items;
          })()}
        </Select>
      </FormControl>
    </>
  );
};

// ============================================================================
// Main Component
// ============================================================================

export const MultiSelect = (props: FieldProps) => {
  const {
    label,
    helperText,
    required,
    advancedHelperText,
    disabled,
    state,
    setFieldData,
    handleBlur,
    ElementProps,
    conditionValues,
  } = props;

  const rawValue = state.value?.data;
  const value: string[] = Array.isArray(rawValue)
    ? rawValue
    : rawValue === '' || rawValue === undefined || rawValue === null
      ? []
      : [rawValue as string];

  const isExpandedChecklist = ElementProps.expandedChecklist ?? true;
  const exclusiveOptions = ElementProps.exclusiveOptions ?? [];
  const enableOtherOption = ElementProps.enableOtherOption ?? false;
  // Sibling / parent / metadata bag from ConditionValuesContext — this field's
  // TanStack state is not enough to evaluate option.condition (including
  // conditions that reference this MultiSelect itself).
  const visibleOptions = visibleChoiceOptions(
    ElementProps.options,
    conditionValues ?? {},
    value
  );
  const otherOptionPosition = otherOptionPositionAmongVisible(
    ElementProps.options,
    visibleOptions,
    ElementProps.otherOptionPosition
  );
  // Form values and exclusiveOptions refer to values, not display labels.
  const predefinedValues = ElementProps.options.map(opt => opt.value);

  const {setOtherSelected, hasOtherSelected, otherText, handleOtherTextChange} =
    useOtherOption({
      enableOtherOption,
      rawValue: value,
      predefinedValues,
      setFieldData,
    });

  // Only predefined values are passed to the selection controls; Other is separate.
  const selectedPredefined = value.filter(v => predefinedValues.includes(v));
  const otherValues = value.filter(v => isOtherOptionValue(v));

  const handleChange = (newValues: string[]) => {
    if (enableOtherOption) {
      const hasOtherMarker = newValues.includes(OTHER_MARKER);

      const realValues = newValues.filter(
        v => v !== OTHER_MARKER && !isOtherOptionValue(v)
      );

      if (hasOtherMarker) {
        if (otherValues.length > 0) {
          // Preserve existing "Other: xxx" value
          setFieldData([...realValues, ...otherValues]);
        } else {
          // Store "Other: " prefix immediately so required validation passes
          setOtherSelected(true);
          setFieldData([...realValues, OTHER_PREFIX]);
        }
      } else {
        setOtherSelected(false);
        setFieldData(realValues);
      }
    } else {
      setFieldData(newValues);
    }
  };

  const uiValue = hasOtherSelected
    ? [...selectedPredefined, OTHER_MARKER]
    : selectedPredefined;

  return (
    <FieldWrapper
      heading={label}
      subheading={helperText}
      required={required}
      advancedHelperText={advancedHelperText}
      errors={props.state.meta.errors as unknown as string[]}
    >
      <Box sx={{mb: 1}}>
        {isExpandedChecklist ? (
          <ExpandedChecklist
            options={visibleOptions}
            value={uiValue}
            onChange={handleChange}
            exclusiveOptions={exclusiveOptions}
            disabled={disabled}
            enableOtherOption={enableOtherOption}
            otherOptionPosition={otherOptionPosition}
            otherText={otherText}
            onOtherTextChange={handleOtherTextChange}
            hasOtherSelected={hasOtherSelected}
            onBlur={handleBlur}
          />
        ) : (
          <MuiMultiSelect
            options={visibleOptions}
            value={uiValue}
            onChange={handleChange}
            exclusiveOptions={exclusiveOptions}
            disabled={disabled}
            onBlur={handleBlur}
            enableOtherOption={enableOtherOption}
            otherOptionPosition={otherOptionPosition}
            otherText={otherText}
            onOtherTextChange={handleOtherTextChange}
            hasOtherSelected={hasOtherSelected}
          />
        )}
      </Box>
    </FieldWrapper>
  );
};

// ============================================================================
// Value Schema
// ============================================================================

const valueSchema = (props: MultiSelectFieldProps) => {
  // Validate stored selections against the configured values.
  const optionValues = props.ElementProps.options.map(option => option.value);
  const enableOtherOption = props.ElementProps.enableOtherOption ?? false;

  // Bounded to stop maliciously long values / oversized arrays
  const boundedItem = z.string().max(INPUT_LIMITS.SHORT_TEXT_MAX_LENGTH);

  if (optionValues.length === 0) {
    let baseSchema = z.array(boundedItem, {
      error: 'Please select at least one option',
    });
    if (props.required) {
      baseSchema = baseSchema.min(1, {
        message: 'Please select at least one option',
      });
    }
    return schemaWithAbsent([], baseSchema);
  }

  if (enableOtherOption) {
    const baseSchema = z.array(boundedItem, {
      error: 'Please select at least one option',
    });

    if (props.required) {
      return schemaWithAbsent(
        [],
        baseSchema
          .min(1, {message: 'Please select at least one option'})
          .refine(
            values => {
              return values.every(v => {
                if (optionValues.includes(v)) return true;
                // accept any "Other: " value, even if empty
                if (v.startsWith(OTHER_PREFIX)) return true;
                return false;
              });
            },
            {
              message: 'Please select valid options',
            }
          )
      );
    }

    return schemaWithAbsent(
      [],
      baseSchema.refine(
        values => {
          return values.every(v => {
            if (optionValues.includes(v)) return true;
            if (v.startsWith(OTHER_PREFIX)) return true;
            return false;
          });
        },
        {
          message: 'Please select valid options',
        }
      )
    );
  }

  let baseSchema = z.array(
    z.enum(optionValues as [string, ...string[]], {
      error: 'Please select a valid option',
    }),
    {
      error: 'Please select at least one option',
    }
  );

  if (props.required) {
    baseSchema = baseSchema.min(1, {
      message: 'Please select at least one option',
    });
  }

  return schemaWithAbsent([], baseSchema);
};

// ============================================================================
// Field Registration
// ============================================================================

export const multiSelectFieldSpec: FieldInfo<FieldProps> = {
  namespace: 'faims-custom',
  name: 'MultiSelect',
  returns: 'faims-core::Array',
  component: MultiSelect,
  fieldPropsSchema: MultiSelectFieldPropsSchema,
  fieldDataSchemaFunction: valueSchema,
  view: {
    component: props => {
      let content: string[] = [];
      if (Array.isArray(props.value)) {
        content = props.value;
      }
      return <ListWrapper content={content}></ListWrapper>;
    },
    config: {},
  },
  consumesConditionValues: true,
  conditionValueKind: 'multi-choice',
  extractVocab: extractChoiceOptionsVocab,
};
