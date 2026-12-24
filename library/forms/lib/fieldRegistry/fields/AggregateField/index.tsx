// SPDX-License-Identifier: Apache-2.0
import {TextField as MuiTextField} from '@mui/material';
import z from 'zod';
import {
  AGGREGATE_FIELD_NAME,
  AggregateParametersSchema,
  BaseFieldParametersSchema,
  evaluateAggregate,
} from '@faims3/data-model';
import {FormFieldContextProps} from '../../../formModule/types';
import {DefaultRenderer} from '../../../rendering/fields/fallback';
import {schemaWithAbsent} from '../../../validationModule/readableErrors';
import {FieldInfo} from '../../types';
import FieldWrapper from '../wrappers/FieldWrapper';

// The aggregate parameters are defined in data-model, where the aggregate
// pass parses them.
const AggregateFieldPropsSchema = BaseFieldParametersSchema.extend(
  AggregateParametersSchema.shape
);

type AggregateFieldProps = z.infer<typeof AggregateFieldPropsSchema>;
type AggregateFieldFullProps = AggregateFieldProps & FormFieldContextProps;

/**
 * Why the field has no value to show: a configuration fault, or an input on
 * this record that is still blank. Null when the aggregate can be evaluated.
 */
const aggregateProblem = (
  props: AggregateFieldFullProps
): {message: string; fault: boolean} | null => {
  const {config} = props;
  if (config.mode !== 'full' || typeof config.dataEngine !== 'function') {
    return null;
  }
  const parameters = AggregateParametersSchema.safeParse(props);
  if (!parameters.success) {
    return {message: 'This aggregate is not configured.', fault: true};
  }
  // Evaluated over no records: only the configuration and this record's
  // inputs are being checked.
  const resolution = evaluateAggregate({
    parameters: parameters.data,
    records: [],
    values: props.conditionValues ?? {},
    uiSpecification: config.dataEngine().uiSpec,
  });
  switch (resolution.kind) {
    case 'relation-not-found':
      return {
        message: 'Configured related records field not found',
        fault: true,
      };
    case 'misconfigured':
      return {message: resolution.reason, fault: true};
    case 'awaiting-input':
      return {message: resolution.reason, fault: false};
    default:
      return null;
  }
};

/**
 * Read-only field showing an aggregate (mean, sum, count, ...) of a field on
 * the records linked through a Related Records field of this form. The value
 * is computed at the form-manager level from the linked records (see
 * useAggregateRecords), so this component renders the current value, or the
 * reason there is none.
 */
const AggregateField = (props: AggregateFieldFullProps) => {
  const rawValue = props.state.value?.data;
  const problem = aggregateProblem(props);

  let content: React.ReactNode;
  if (props.config.mode === 'preview') {
    content = (
      <MuiTextField
        value=""
        placeholder="Value from linked records (shown when editing a record)"
        fullWidth
        disabled
        variant="outlined"
      />
    );
  } else if (problem) {
    content = (
      <MuiTextField
        value={problem.message}
        fullWidth
        disabled
        variant="outlined"
        error={problem.fault}
      />
    );
  } else {
    content = (
      <MuiTextField
        value={
          rawValue === null || rawValue === undefined ? '' : String(rawValue)
        }
        fullWidth
        disabled
        variant="outlined"
        onBlur={props.handleBlur}
      />
    );
  }

  return (
    <FieldWrapper
      heading={props.label}
      required={props.required}
      subheading={props.helperText}
      advancedHelperText={props.advancedHelperText}
      errors={props.state.meta.errors as unknown as string[]}
    >
      {content}
    </FieldWrapper>
  );
};

// Null until a linked record supplies a value.
const valueSchema = (props: AggregateFieldProps) => {
  const base = schemaWithAbsent(
    null,
    z.number({error: 'Enter a valid number'}).nullable()
  );
  if (props.required) {
    return base.refine(v => v !== null, {
      message: 'No values are available from the linked records yet.',
    });
  }
  return base;
};

export const aggregateFieldSpec: FieldInfo<AggregateFieldFullProps> = {
  namespace: 'faims-custom',
  name: AGGREGATE_FIELD_NAME,
  returns: 'faims-core::Number',
  component: AggregateField,
  fieldPropsSchema: AggregateFieldPropsSchema,
  fieldDataSchemaFunction: valueSchema,
  // The tolerance of a settled aggregate is read off this record.
  consumesConditionValues: true,
  conditionValueKind: 'ordered',
  view: {component: DefaultRenderer, config: {}},
};
